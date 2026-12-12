"""Per-request timeline relative to the Sign In tap from CFNetwork logs. Prints host, status and time only."""
import json, re, sys, datetime
path, tap = sys.argv[1], float(sys.argv[2])
short = {'clerk.hafa-recipes.com': 'clerk', 'recipe-api-x5na.onrender.com': 'api', 'clients3.google.com': 'probe'}
hosts, rows = {}, []
for line in open(path):
    try: e = json.loads(line)
    except ValueError: continue
    msg = e.get('eventMessage', '')
    for cid, host in re.findall(r'\[C(\d+) [^\]]*?url: https://([^/\s,:]+)', msg):
        hosts.setdefault(cid, host)
    if e.get('category') == 'Summary':
        ts = datetime.datetime.strptime(e['timestamp'][:26], '%Y-%m-%d %H:%M:%S.%f').replace(
            tzinfo=datetime.timezone(datetime.timedelta(hours=10))).timestamp()
        c = re.search(r'connection=(\d+)', msg); st = re.search(r'response_status=(\d+)', msg)
        rows.append((ts - tap, c.group(1) if c else '?', st.group(1) if st else '-'))
window = [r for r in rows if -1 <= r[0] <= float(sys.argv[3] if len(sys.argv) > 3 else 60)]
for t, c, st in window:
    print(f'{t:6.2f}s C{c:<3} {short.get(hosts.get(c, "?"), hosts.get(c, "?")):8} {st}')
api = [t for t, c, st in window if short.get(hosts.get(c)) == 'api']
print('api requests:', len(api), 'first %.2fs' % api[0] if api else '', '10th %.2fs' % api[9] if len(api) > 9 else '')
