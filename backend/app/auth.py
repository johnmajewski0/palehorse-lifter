"""Pale Horse shared competition workspace: individual login and revocable sessions."""
import hashlib
import hmac
import html
import os
import re
import secrets
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from threading import Lock
from urllib.parse import parse_qs, urlsplit

import psycopg
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

router = APIRouter(prefix="/api/auth")
DB = os.environ["DATABASE_URL"]
KEY = os.environ["PALEHORSE_API_KEY"]
ORIGIN = os.getenv("PALEHORSE_AUTH_ORIGIN", "https://powerlifting.palehorsebarbell.com").rstrip("/")
if ORIGIN not in {"https://powerlifting.palehorsebarbell.com", "http://localhost:8087", "http://127.0.0.1:8087"}:
    raise RuntimeError("Unexpected PALEHORSE_AUTH_ORIGIN")
SECURE = ORIGIN.startswith("https://")
COOKIE = "palehorse_session"
ROUNDS = 600_000
DDL = """
CREATE TABLE IF NOT EXISTS auth_users (
 username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS auth_sessions (
 token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES auth_users(username),
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
"""

def initialize(conn):
    conn.execute(DDL, prepare=False)

def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ROUNDS)
    return f"{salt.hex()}:{digest.hex()}"

DUMMY = hash_password(secrets.token_hex(32))

def verify_password(password, stored):
    try:
        salt, _ = stored.split(":", 1)
        return hmac.compare_digest(hash_password(password, bytes.fromhex(salt)), stored)
    except (TypeError, ValueError):
        return False

def token_digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()

def valid_token(token):
    return bool(re.fullmatch(r"[A-Za-z0-9_-]{43}", token or ""))

def current_user(request):
    token = request.cookies.get(COOKIE, "")
    if not valid_token(token):
        return None
    with psycopg.connect(DB) as conn:
        row = conn.execute("""SELECT s.username FROM auth_sessions s JOIN auth_users u USING(username)
          WHERE s.token_hash=%s AND s.expires_at>now() AND u.enabled""", (token_digest(token),)).fetchone()
    return row[0] if row else None

def no_cache(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Frame-Options"] = "DENY"
    return response

def page(body, title="Sign in", status=200):
    return no_cache(HTMLResponse("""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>""" + html.escape(title) + """ | Pale Horse Barbell</title>
<style> *{box-sizing:border-box} body{margin:0;min-height:100vh;display:grid;place-items:center;background:#c7c7c7;font:16px system-ui,sans-serif;color:#fff;padding:20px} main{width:min(100%,440px);background:#101010;border-radius:8px;padding:32px;box-shadow:0 8px 32px #0004} header{text-align:center} img{width:145px;max-width:70%;height:auto} h1{font-size:24px;letter-spacing:2px;margin:12px 0 4px} .sub{font-size:12px;letter-spacing:2px;color:#bbb} h2{margin:26px 0 18px;font-size:21px} label{display:block;margin:15px 0 6px} input:not([type=checkbox]){width:100%;font:inherit;padding:12px;border:1px solid #777;border-radius:4px;background:#242424;color:white} .remember{display:flex;align-items:center;gap:8px;font-size:14px} button,.button{display:block;text-align:center;width:100%;padding:13px;margin-top:20px;border:0;border-radius:4px;background:#eee;color:#111;font:600 15px system-ui;text-decoration:none;cursor:pointer} p{line-height:1.5} .error{color:#ffc5c5} small{color:#bbb} a{color:white} </style></head><body><main><header><img src="/palehorse-emblem.png" alt="Pale Horse emblem"><h1>PALE HORSE BARBELL</h1><div class="sub">COMPETITION MANAGEMENT</div></header>""" + body + "</main></body></html>", status_code=status))

def login_page(error="", status=200):
    message = f'<p class="error" role="alert">{html.escape(error)}</p>' if error else ""
    response = page('<h2>Sign in</h2>' + message + '''<form method="post" action="/api/auth/login">
<label for="username">Username</label><input id="username" name="username" autocomplete="username" maxlength="64" required autofocus>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
<label class="remember"><input name="remember" type="checkbox" value="yes"> Remember me on this trusted device</label>
<button type="submit">SIGN IN</button></form><p><small>Use a trusted computer. Competition drafts are stored locally for offline use.</small></p>''', status=status)
    response.headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    return response

def origin_ok(request):
    return request.headers.get("origin") == ORIGIN

# One Uvicorn worker in the existing deployment. Bound the total password checks.
_attempts = deque()
_lock = Lock()

def allowed_attempt():
    now = time.monotonic()
    with _lock:
        while _attempts and now - _attempts[0] >= 300:
            _attempts.popleft()
        if len(_attempts) >= 30:
            return False
        _attempts.append(now)
        return True

def authenticate(username, password, remember, old_token):
    with psycopg.connect(DB) as conn:
        row = conn.execute("SELECT password_hash,enabled FROM auth_users WHERE username=%s", (username,)).fetchone()
        valid = verify_password(password, row[0] if row else DUMMY)
        if not (row and row[1] and valid):
            return None
        token = secrets.token_urlsafe(32)
        seconds = 30 * 86400 if remember else 12 * 3600
        conn.execute("DELETE FROM auth_sessions WHERE expires_at<=now()")
        if valid_token(old_token):
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=%s", (token_digest(old_token),))
        conn.execute("INSERT INTO auth_sessions(token_hash,username,expires_at) VALUES (%s,%s,%s)",
                     (token_digest(token), username, datetime.now(timezone.utc)+timedelta(seconds=seconds)))
        return token, seconds

@router.get("/login")
def show_login(request: Request):
    if current_user(request):
        return no_cache(RedirectResponse("/", status_code=303))
    return login_page()

@router.post("/login")
async def login(request: Request):
    if not origin_ok(request):
        return login_page("Invalid request. Open the sign-in page again.", 403)
    if not request.headers.get("content-type", "").lower().startswith("application/x-www-form-urlencoded"):
        return login_page("Invalid request.", 400)
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body)>8192:
            return login_page("Invalid request.", 400)
    try:
        form = parse_qs(body.decode("utf-8"), max_num_fields=8)
        username = form.get("username", [""])[0].strip().lower()
        password = form.get("password", [""])[0]
        remember = form.get("remember", [""])[0] == "yes"
    except (UnicodeError, ValueError):
        return login_page("Invalid request.", 400)
    if not allowed_attempt():
        response = login_page("Too many sign-in attempts. Try again in a few minutes.", 429)
        response.headers["Retry-After"] = "300"
        return response
    if not re.fullmatch(r"[a-z0-9_.-]{1,64}", username) or not 1 <= len(password) <= 256:
        return login_page("Incorrect username or password.", 401)
    result = await run_in_threadpool(authenticate, username, password, remember, request.cookies.get(COOKIE,""))
    if result is None:
        return login_page("Incorrect username or password.", 401)
    token, seconds = result
    response = no_cache(RedirectResponse("/", status_code=303))
    response.set_cookie(COOKIE, token, max_age=seconds if remember else None, httponly=True, secure=SECURE, samesite="lax", path="/")
    return response

@router.get("/check")
def check(request: Request):
    # Only the trusted Caddy forward_auth request may use this endpoint.
    if not hmac.compare_digest(request.headers.get("x-api-key", ""), KEY):
        raise HTTPException(401, "Unauthorized")
    method = request.headers.get("x-forwarded-method", "").upper()
    uri = request.headers.get("x-forwarded-uri", "")
    if not method or not uri.startswith("/"):
        return no_cache(JSONResponse({"detail":"Invalid gateway request"}, status_code=403))
    if method not in {"GET", "HEAD", "OPTIONS"} and not origin_ok(request):
        return no_cache(JSONResponse({"detail":"Invalid request origin"}, status_code=403))
    if current_user(request):
        return no_cache(Response(status_code=204))
    if urlsplit(uri).path.startswith("/api/"):
        return no_cache(JSONResponse({"detail":"Sign-in required"}, status_code=401))
    return no_cache(RedirectResponse("/api/auth/login", status_code=303))

@router.get("/logout")
def logout_page(request: Request):
    return page('''<h2>Sign out</h2><p>Save your competition before signing out. Local drafts remain on this device.</p><form method="post" action="/api/auth/logout"><button type="submit">SIGN OUT</button></form><a class="button" href="/">Return to competition</a>''', title="Sign out")

@router.post("/logout")
def logout(request: Request):
    if not origin_ok(request):
        return no_cache(JSONResponse({"detail":"Invalid request origin"}, status_code=403))
    token = request.cookies.get(COOKIE, "")
    if valid_token(token):
        with psycopg.connect(DB) as conn:
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=%s", (token_digest(token),))
    response = no_cache(RedirectResponse("/api/auth/login", status_code=303))
    response.delete_cookie(COOKIE, path="/", secure=SECURE, httponly=True, samesite="lax")
    return response

if __name__ == "__main__":
    import argparse
    import getpass
    parser = argparse.ArgumentParser(description="Create or reset a website login; revoke old sessions")
    parser.add_argument("username")
    args = parser.parse_args()
    username = args.username.strip().lower()
    if not re.fullmatch(r"[a-z0-9_.-]{1,64}", username):
        raise SystemExit("Invalid username")
    password = getpass.getpass("New website password (12+ characters): ")
    if not 12 <= len(password) <= 256 or password != getpass.getpass("Confirm password: "):
        raise SystemExit("Password length or confirmation failed; no changes made")
    with psycopg.connect(DB) as conn:
        initialize(conn)
        conn.execute("INSERT INTO auth_users(username,password_hash) VALUES (%s,%s) ON CONFLICT(username) DO UPDATE SET password_hash=EXCLUDED.password_hash, enabled=TRUE", (username, hash_password(password)))
        conn.execute("DELETE FROM auth_sessions WHERE username=%s", (username,))
    print("Website account ready:", username)
