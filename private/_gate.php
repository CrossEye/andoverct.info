<?php
/**
 * _gate.php — front controller for the /private section (PHP 7.0 safe).
 *
 * The .htaccess routes every non-file URL under /private/ here as
 *   _gate.php?path=<sub-path>
 * and also serves this file as the 403 ErrorDocument for denied raw content
 * hits. Responsibilities: bootstrap session, resolve the subsection, gate on a
 * per-subsection authorization check, and stream protected files via readfile()
 * only after that check passes.
 *
 * Endpoints (Phase 2 has working session + content serving via a TEMP dev login;
 * verify / request-link / admin are stubs filled in by later phases):
 *   /private/<sub>/                 login page  ->  content (once authorized)
 *   /private/<sub>/request-link     [Phase 3] email a magic link
 *   /private/verify?token=...       [Phase 3] consume a magic link
 *   /private/admin                  [Phase 4] owner console
 *   /private/logout                 clear the session
 */

require_once __DIR__ . '/_lib/config.php';
require_once __DIR__ . '/_lib/auth.php';
require_once __DIR__ . '/_lib/users.php';
require_once __DIR__ . '/_lib/tokens.php';
require_once __DIR__ . '/_lib/mailer.php';
require_once __DIR__ . '/_lib/render.php';

priv_bootstrap_data();
priv_session_start();

$path = ltrim(priv_route_path(), '/');

// ---- top-level endpoints ---------------------------------------------------
if ($path === 'logout') {
    if ($_SERVER['REQUEST_METHOD'] === 'POST' && priv_csrf_check()) {
        priv_audit('logout', priv_current_email());
        priv_logout();
    }
    priv_redirect(PRIV_BASE_PATH . '/');
}

if ($path === 'verify') {
    priv_token_gc();
    // GET never consumes the token — it only shows a confirm button. Link
    // scanners (Proofpoint/Safe Links) pre-fetch via GET; not consuming here
    // keeps the single-use token alive until the human submits the form.
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        $token = isset($_GET['token']) ? (string) $_GET['token'] : '';
        priv_render_confirm($token);
        exit;
    }
    // POST: actually consume + sign in. (The token itself is the capability, so
    // no CSRF is required here; requiring a human click is what defeats scanners.)
    $token = isset($_POST['token']) ? (string) $_POST['token'] : '';
    $res = priv_token_consume($token);
    if (!$res) {
        priv_render_notice('Link expired',
            'That sign-in link is invalid or has already been used. Please request a new one.',
            'err', 400);
        exit;
    }
    priv_login($res['sub'], $res['email']);      // regenerates id before any output
    priv_audit('login', $res['sub'] . ' ' . $res['email']);
    priv_redirect(PRIV_BASE_PATH . '/' . $res['sub'] . '/');
}

if ($path === 'admin' || strpos($path, 'admin/') === 0) {
    priv_handle_admin($path);
    exit;
}

// ---- subsection routing ----------------------------------------------------
$segs = ($path === '') ? array() : explode('/', $path);
$sub  = count($segs) ? $segs[0] : '';

if ($sub === '') {
    priv_render_notice('Private area',
        'This section is private. Please use the specific area link you were given.', 'ok');
    exit;
}

if (!preg_match('/^[a-z0-9-]+$/', $sub)
    || !is_file(PRIV_SUBS_DIR . '/' . $sub . '/_meta.json')) {
    // Reached as the 403 ErrorDocument (a denied raw content hit)? The host's
    // error subrequest doesn't expose the original path, so we can't pinpoint
    // the subsection — show a generic "this is private" message, not "not found".
    if (isset($_SERVER['REDIRECT_STATUS'])) {
        priv_render_notice('Private',
            'This content is private. Open the area from the link you were given and sign in.',
            'err', 403);
    } else {
        priv_render_notice('Not found', 'There is no such private area.', 'err', 404);
    }
    exit;
}
$meta = priv_json_read(PRIV_SUBS_DIR . '/' . $sub . '/_meta.json', array());
$rest = implode('/', array_slice($segs, 1));

// Canonicalize a bare subsection root to a trailing slash. Served content is a
// directory index (index.html) whose relative links (./x/, pieces/…) resolve
// against the request URL's "directory": without the slash the browser treats
// /private/ as the base and the links escape the subsection. A GET/HEAD of the
// slashless root gets one 301 to the slashed form; auth and content are handled
// there. (Sub-paths and POSTs — e.g. request-link — are left alone.)
if ($rest === '' && substr($path, -1) !== '/'
    && ($_SERVER['REQUEST_METHOD'] === 'GET' || $_SERVER['REQUEST_METHOD'] === 'HEAD')) {
    priv_redirect(PRIV_BASE_PATH . '/' . $sub . '/', 301);
}

// subsection endpoint: request a magic link
if ($rest === 'request-link') {
    priv_handle_request_link($sub, $meta);
    exit;
}

// ---- the gate --------------------------------------------------------------
if (!priv_is_authorized($sub)) {
    priv_render_login($sub, $meta);
    exit;
}

priv_serve_content($sub, $rest, $meta);


// ===========================================================================
// helpers
// ===========================================================================

// Resolve the request path under /private/, whether routed via ?path= (normal)
// or reached as the 403 ErrorDocument (derive from the original URL).
function priv_route_path() {
    if (isset($_GET['path'])) { return (string) $_GET['path']; }
    $u = isset($_SERVER['REDIRECT_URL']) ? $_SERVER['REDIRECT_URL']
       : (isset($_SERVER['REQUEST_URI']) ? $_SERVER['REQUEST_URI'] : '');
    $u = explode('?', $u, 2);
    $u = $u[0];
    $base = PRIV_BASE_PATH . '/';
    $pos = strpos($u, $base);
    if ($pos !== false) { $u = substr($u, $pos + strlen($base)); }
    // A denied raw hit is /private/subsections/<sub>/...; hide the physical dir
    // so it maps to the same <sub>/... the gate understands.
    $u = preg_replace('#^subsections/#', '', $u);
    return $u;
}

function priv_redirect($to, $status = 302) {
    if (!headers_sent()) { header('Location: ' . $to, true, $status); }
    exit;
}

// Handle a POSTed "email me a link" request. Never reveals whether an address is
// on the list: the success page is identical for allowed, not-allowed, and
// rate-limited inputs; a link is minted + mailed only when the email is allowed.
function priv_handle_request_link($sub, $meta) {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !priv_csrf_check()) {
        priv_render_login($sub, $meta,
            array('type' => 'err', 'msg' => 'Your session expired — please try again.'));
        return;
    }
    $raw = isset($_POST['email']) ? (string) $_POST['email'] : '';
    $email = priv_norm_email($raw);
    if (!priv_valid_email($email)) {
        priv_render_login($sub, $meta,
            array('type' => 'err', 'msg' => 'Please enter a valid email address.'), $raw);
        return;
    }

    $ipOk = priv_rate_ok('ip:' . priv_client_ip(), 20, 3600);
    $emOk = priv_rate_ok('em:' . $email, 5, 3600);
    if ($ipOk && $emOk && priv_is_allowed($sub, $email)) {
        $token = priv_token_create($sub, $email);
        $link = PRIV_SITE_ORIGIN . PRIV_BASE_PATH . '/verify?token=' . $token;
        $sent = priv_send_login_link($email, $meta, $link);
        priv_audit($sent ? 'link-sent' : 'link-send-failed', $sub . ' ' . $email);
    } else {
        priv_audit(($ipOk && $emOk) ? 'link-denied' : 'link-ratelimited', $sub . ' ' . $email);
    }

    priv_render_notice('Check your email',
        'If your address is on the list for this area, a sign-in link is on its way. '
        . 'It expires in 15 minutes. You can close this tab.', 'ok');
}

// ---- admin console (owner-gated) ------------------------------------------
function priv_handle_admin($path) {
    $action = ($path === 'admin') ? '' : substr($path, strlen('admin/'));
    $authed = priv_is_authorized('admin') && priv_current_is_owner();

    if (!$authed) {
        if ($action === 'request-link') { priv_handle_admin_request_link(); return; }
        priv_render_admin_login();
        return;
    }
    if ($action === 'add' || $action === 'remove') { priv_admin_mutate($action); return; }
    if ($action === 'mintlink') { priv_admin_mintlink(); return; }
    if ($action === 'promote') {
        require_once __DIR__ . '/_lib/promote.php';
        ta_handle();
        return;
    }

    $subs = priv_list_subsections();
    foreach ($subs as $i => $s) { $subs[$i]['users'] = priv_list_users($s['id']); }
    $flash = null;
    if (!empty($_SESSION['admin_flash'])) {
        $flash = $_SESSION['admin_flash'];
        unset($_SESSION['admin_flash']);
    }
    $link = null;
    if (!empty($_SESSION['admin_link'])) {
        $link = $_SESSION['admin_link'];
        unset($_SESSION['admin_link']);
    }
    $open = null;
    if (!empty($_SESSION['admin_open'])) {
        $open = $_SESSION['admin_open'];
        unset($_SESSION['admin_open']);
    }
    priv_render_admin_console($subs, $flash, $link, $open);
}

// Owner-only: email an admin-scoped magic link. Same no-enumeration discipline.
function priv_handle_admin_request_link() {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !priv_csrf_check()) {
        priv_render_admin_login(array('type' => 'err', 'msg' => 'Your session expired — please try again.'));
        return;
    }
    $raw = isset($_POST['email']) ? (string) $_POST['email'] : '';
    $email = priv_norm_email($raw);
    if (!priv_valid_email($email)) {
        priv_render_admin_login(array('type' => 'err', 'msg' => 'Please enter a valid email address.'), $raw);
        return;
    }
    $ipOk = priv_rate_ok('ip:' . priv_client_ip(), 20, 3600);
    $emOk = priv_rate_ok('em:' . $email, 5, 3600);
    if ($ipOk && $emOk && priv_is_owner($email)) {
        $token = priv_token_create('admin', $email);
        $link = PRIV_SITE_ORIGIN . PRIV_BASE_PATH . '/verify?token=' . $token;
        $sent = priv_send_login_link($email, array('title' => 'the admin console'), $link);
        priv_audit($sent ? 'admin-link-sent' : 'admin-link-send-failed', $email);
    } else {
        priv_audit(($ipOk && $emOk) ? 'admin-link-denied' : 'admin-link-ratelimited', $email);
    }
    priv_render_notice('Check your email',
        'If that address is an owner, a sign-in link is on its way. It expires in 15 minutes.', 'ok');
}

// Owner-only: add/remove an allowlist email, then redirect back to the console.
function priv_admin_mutate($action) {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !priv_csrf_check()) {
        $_SESSION['admin_flash'] = array('type' => 'err', 'msg' => 'Action failed (session/CSRF). Try again.');
        priv_redirect(PRIV_BASE_PATH . '/admin');
    }
    $sub = isset($_POST['sub']) ? (string) $_POST['sub'] : '';
    $email = priv_norm_email(isset($_POST['email']) ? $_POST['email'] : '');

    $valid = false;
    foreach (priv_list_subsections() as $s) { if ($s['id'] === $sub) { $valid = true; break; } }
    if (!$valid) {
        $_SESSION['admin_flash'] = array('type' => 'err', 'msg' => 'Unknown area.');
        priv_redirect(PRIV_BASE_PATH . '/admin');
    }

    if ($action === 'add') {
        if (priv_add_user($sub, $email)) {
            priv_audit('admin-add', $sub . ' ' . $email);
            $_SESSION['admin_flash'] = array('type' => 'ok', 'msg' => 'Added ' . $email . ' to ' . $sub . '.');
        } else {
            $_SESSION['admin_flash'] = array('type' => 'err', 'msg' => 'That is not a valid email.');
        }
    } else {
        priv_remove_user($sub, $email);
        priv_audit('admin-remove', $sub . ' ' . $email);
        $_SESSION['admin_flash'] = array('type' => 'ok', 'msg' => 'Removed ' . $email . ' from ' . $sub . '.');
    }
    // Keep the section the owner just edited expanded after the redirect (the
    // fragment scrolls to it; admin_open re-opens it since sections default shut).
    $_SESSION['admin_open'] = $sub;
    priv_redirect(PRIV_BASE_PATH . '/admin#' . $sub);
}

// Owner-only: mint a real single-use sign-in link for an allowlisted user and
// show it in the console for the owner to hand over out-of-band (no email).
function priv_admin_mintlink() {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !priv_csrf_check()) {
        $_SESSION['admin_flash'] = array('type' => 'err', 'msg' => 'Action failed (session/CSRF). Try again.');
        priv_redirect(PRIV_BASE_PATH . '/admin');
    }
    $sub = isset($_POST['sub']) ? (string) $_POST['sub'] : '';
    $email = priv_norm_email(isset($_POST['email']) ? $_POST['email'] : '');

    $valid = false;
    foreach (priv_list_subsections() as $s) { if ($s['id'] === $sub) { $valid = true; break; } }
    if (!$valid || !priv_is_allowed($sub, $email)) {
        $_SESSION['admin_flash'] = array('type' => 'err', 'msg' => 'That user is not on that area\'s list.');
        priv_redirect(PRIV_BASE_PATH . '/admin');
    }
    $token = priv_token_create($sub, $email);
    $_SESSION['admin_link'] = array(
        'url'   => PRIV_SITE_ORIGIN . PRIV_BASE_PATH . '/verify?token=' . $token,
        'email' => $email,
        'sub'   => $sub,
    );
    priv_audit('admin-mintlink', $sub . ' ' . $email);
    $_SESSION['admin_open'] = $sub;
    priv_redirect(PRIV_BASE_PATH . '/admin#' . $sub);
}

// Pick a directory index: a dynamic index.php (executed) takes precedence over
// a static index.html, so a subsection can opt into server-side rendering just
// by shipping an index.php.
function priv_dir_index($dir) {
    return is_file(rtrim($dir, '/') . '/index.php') ? 'index.php' : 'index.html';
}

// Stream a protected file after the auth check, with path-traversal containment
// modeled on idx.php. $rest is the path within the subsection ('' => dir index).
// A .php target is executed in-process (see below) rather than streamed.
function priv_serve_content($sub, $rest, $meta = array()) {
    $base = realpath(PRIV_SUBS_DIR . '/' . $sub);
    if ($base === false) {
        priv_render_notice('Not found', 'Missing content.', 'err', 404);
        exit;
    }
    if ($rest === '' || substr($rest, -1) === '/') {
        $rest .= priv_dir_index($base . '/' . $rest);
    }
    if (strpos($rest, "\0") !== false || strpos($rest, '..') !== false) {
        priv_render_notice('Bad request', 'Invalid path.', 'err', 400);
        exit;
    }

    $target = realpath($base . '/' . $rest);
    if ($target !== false && is_dir($target)) {
        $target = realpath($target . '/' . priv_dir_index($target));
    }
    // must exist, be a regular file, and stay inside the subsection dir
    if ($target === false || !is_file($target)
        || strpos($target . DIRECTORY_SEPARATOR, $base . DIRECTORY_SEPARATOR) !== 0) {
        priv_render_notice('Not found', 'That page was not found in this area.', 'err', 404);
        exit;
    }
    $bn = basename($target);
    if ($bn === '_meta.json' || $bn[0] === '.') {
        priv_render_notice('Not found', 'That page was not found in this area.', 'err', 404);
        exit;
    }

    $ext = strtolower(pathinfo($target, PATHINFO_EXTENSION));

    // Dynamic page: execute owner-authored PHP in-process so it can read the
    // session (priv_current_is_owner(), priv_current_email()) and $meta. This
    // content is deployed by the owner over FTP — same trust boundary as
    // _gate.php, never user-uploaded — so include() is safe here. Executing
    // (rather than streaming) .php also prevents leaking the source as bytes.
    // Buffered so we can honor HEAD and set Content-Length; a page may still
    // override headers (e.g. Content-Type) while output is buffered.
    if ($ext === 'php') {
        if (!headers_sent()) {
            header('Content-Type: text/html; charset=utf-8');
            header('Cache-Control: private, no-store');
            header('X-Content-Type-Options: nosniff');
            header('Referrer-Policy: no-referrer');
            header('X-Frame-Options: DENY');
        }
        ob_start();
        include $target;
        $out = ob_get_clean();
        if (!headers_sent()) { header('Content-Length: ' . strlen($out)); }
        if ($_SERVER['REQUEST_METHOD'] !== 'HEAD') { echo $out; }
        exit;
    }

    $mimes = array(
        'html' => 'text/html; charset=utf-8', 'htm' => 'text/html; charset=utf-8',
        'css'  => 'text/css; charset=utf-8',  'js'  => 'application/javascript; charset=utf-8',
        'json' => 'application/json; charset=utf-8', 'txt' => 'text/plain; charset=utf-8',
        'csv'  => 'text/csv; charset=utf-8',  'md'  => 'text/plain; charset=utf-8',
        'svg'  => 'image/svg+xml', 'png' => 'image/png', 'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp',
        'pdf'  => 'application/pdf', 'ico' => 'image/x-icon',
        'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'zip'  => 'application/zip',
        'woff' => 'font/woff', 'woff2' => 'font/woff2',
    );
    $type = isset($mimes[$ext]) ? $mimes[$ext] : 'application/octet-stream';

    if (!headers_sent()) {
        header('Content-Type: ' . $type);
        header('Content-Length: ' . filesize($target));
        header('Cache-Control: private, no-store');
        header('X-Content-Type-Options: nosniff');
        header('Referrer-Policy: no-referrer');
        header('X-Frame-Options: DENY');
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'HEAD') {
        readfile($target);
    }
    exit;
}
