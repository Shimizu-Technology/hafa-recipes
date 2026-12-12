"""One timed fresh-install password sign-in. Never prints snapshots or credentials.

usage: SIM_UDID=<simulator udid> python3 -I signin_run.py <agent-device> <app-path> <label> <out-dir>
"""
import json, os, re, subprocess, sys, time

AD, APP, LABEL, OUT = sys.argv[1:5]
BUNDLE = 'com.shimizutechnology.recipeextractor'
ACCOUNT = os.path.expanduser('~/.local/state/hafa-recipes/app-review-demo-account.txt')
LOAD_LIMIT = 20


def load_gate(limit_s=540):
    """Wait for the one-minute load to drop under LOAD_LIMIT before a native step."""
    waited = 0
    while os.getloadavg()[0] >= LOAD_LIMIT:
        assert waited < limit_s, f'load still {os.getloadavg()[0]:.1f} after {waited}s'
        time.sleep(15)
        waited += 15


def ad(*args, stdin=None, timeout=60):
    result = subprocess.run([AD, *args], input=stdin, capture_output=True, text=True, timeout=timeout)
    return result.returncode, result.stdout + result.stderr


T0 = time.time()


def stage(name):
    print(f'[{time.time() - T0:6.1f}s] {name}', file=sys.stderr, flush=True)


def snapshot():
    try:
        return ad('snapshot', '-i', timeout=40)[1]
    except subprocess.TimeoutExpired:
        return ''


def credentials():
    values = {}
    for line in open(ACCOUNT):
        match = re.match(r'^\s*(username|password)\s*[:=]\s*(.*?)\s*$', line)
        if match:
            values[match.group(1)] = match.group(2)
    return values['username'], values['password']


def wait_for(text, limit=60):
    end = time.time() + limit
    while time.time() < end:
        if text in snapshot():
            return True
        time.sleep(1)
    return False


def ref(tree, pattern):
    match = re.search(r'(@e\d+)\s+' + pattern, tree)
    return match.group(1) if match else None


log = {'label': LABEL}
load_gate()
stage('reinstall')
code, _ = ad('reinstall', BUNDLE, APP, timeout=480)
assert code == 0, 'reinstall'
load_gate()
stage('open')
ad('open', BUNDLE, '--relaunch', timeout=120)
assert wait_for('Sign in to save your recipes', 90), 'guest library'
ad('press', 'label="Sign in"', timeout=60)
assert wait_for('Welcome back', 30), 'sign-in screen'
def find(pattern, tries=4):
    for attempt in range(tries):
        tree = snapshot()
        found = ref(tree, pattern)
        if found:
            return found
        # The keyboard can cover what's below. Never press return here: on the password field it submits the form.
        if attempt % 2 == 0:
            ad('keyboard', 'dismiss', timeout=30)
        else:
            ad('scroll', 'down', timeout=30)
        time.sleep(0.7)
    return None


def fill(pattern, value, name):
    target = find(pattern)
    assert target, name + ' field'
    code, out = ad('fill', target, '--text-stdin', stdin=value)
    if code != 0:
        print(name, 'fill failed:', out.replace(value, '<redacted>').strip().splitlines()[:2])
    assert code == 0, 'fill ' + name


stage('fill')
user, secret = credentials()
fill(r'\[text-field\] "[^"]*"( \[focused\])? \[editable\]', user, 'email')
UDID = os.environ['SIM_UDID']


def paste_password(value):
    """Typing into the secure field drops agent-device's runner, so paste it from the simulator pasteboard."""
    subprocess.run(['xcrun', 'simctl', 'pbcopy', UDID], input=value, text=True, check=True)
    try:
        target = find(r'\[securetextfield\]')
        assert target, 'password field'
        # A tap on the focused field shows the edit menu; the first tap may only focus it.
        paste = None
        for gesture in (('press',), ('press',), ('press',), ('longpress', '900'), ('press',)):
            # Each snapshot renumbers refs, so look the field up again before every tap.
            target = find(r'\[securetextfield\]', tries=1) or target
            ad(gesture[0], target, *gesture[1:], timeout=60)
            time.sleep(1)
            paste = ref(snapshot(), r'\[[a-z-]+\] "Paste"')
            if paste:
                break
        assert paste, 'Paste menu'
        ad('press', paste, timeout=60)
        time.sleep(0.5)
    finally:
        subprocess.run(['xcrun', 'simctl', 'pbcopy', UDID], input='', text=True)
    # Still a secure field: the password was never shown.
    assert find(r'\[securetextfield\]', tries=1), 'password stayed hidden'


paste_password(secret)
del user, secret
sign_in = find(r'\[button\] "Sign In"(?! \[disabled\])')
assert sign_in, 'Sign In enabled'

stage('tap Sign In')
RECORD = os.environ.get('RECORD')
if RECORD:
    # From just before the tap, so a "Preparing" flash after the Library opens shows in the video.
    log['record_requested_epoch'] = time.time()
    ad('record', 'start', RECORD, '--scope', 'device', '--hide-touches', timeout=60)
    log['record_started_epoch'] = time.time()
start = time.time()
log['tap_epoch'] = start
ad('press', sign_in, timeout=60)
log['press_returned_s'] = round(time.time() - start, 2)
events = []
seen = {}
while time.time() - start < 150:
    tree = snapshot()
    now = round(time.time() - start, 1)
    state = (
        'no-snapshot' if not tree.strip() else
        'save-password' if 'Not Now' in tree else
        'preparing' if 'Preparing your recipe library' in tree else
        'unreachable' if 'Can’t reach sign-in' in tree or 'couldn’t reach your recipes' in tree else
        'reconnect' if 'needs reconnecting' in tree else
        'security-step' if 'One quick security step' in tree else
        'sign-in' if 'Welcome back' in tree else
        'library' if '"Open account and settings"' in tree else
        'other'
    )
    if state not in seen:
        seen[state] = now
        stage(f'{state} at {now}s')
    events.append((now, state))
    if state == 'save-password':
        not_now = ref(tree, r'\[button\] "Not Now"')
        if not_now:
            ad('press', not_now, timeout=60)
            log.setdefault('save_password_dismissed_s', round(time.time() - start, 1))
    if state == 'library' and 'library' not in [s for _, s in events[:-1]]:
        # Keep watching after the Library first opens: a re-check closes the gate for a moment.
        settled_at = time.time()
    if 'library' in seen and time.time() - settled_at >= 6:
        break
    time.sleep(0.2)

stage('watched')
if RECORD:
    ad('record', 'stop', timeout=120)
    stage('recording saved')
log['first_seen_s'] = seen
log['library_s'] = seen.get('library')
preparing = [t for t, s in events if s == 'preparing']
log['preparing_window_s'] = [preparing[0], preparing[-1]] if preparing else None
first_library = seen.get('library')
log['after_library'] = [(t, s) for t, s in events if first_library is not None and t > first_library and s != 'library']
log['polls'] = len(events)
ad('screenshot', os.path.join(OUT, f'{LABEL}-end.png'), timeout=60)

def sign_out():
    if log['library_s'] is None:
        return False
    ad('press', 'label="Open account and settings"', timeout=60)
    time.sleep(2)
    for _ in range(10):
        tree = snapshot()
        confirm = ref(tree, r'\[button\] "Sign Out"')
        if confirm:
            ad('press', confirm, timeout=60)
            return wait_for('Welcome back', 30) or wait_for('Sign in to save your recipes', 15)
        cell = ref(tree, r'\[[a-z-]+\] "[^"]*, Sign Out, [^"]*"')
        if cell:
            ad('press', cell, timeout=60)
        else:
            ad('scroll', 'bottom', timeout=60)
        time.sleep(1.5)
    return False


stage('sign out')
log['signed_out'] = sign_out()
with open(os.path.join(OUT, f'{LABEL}.json'), 'w') as handle:
    json.dump({**log, 'events': events}, handle, indent=1)
print(json.dumps(log))
