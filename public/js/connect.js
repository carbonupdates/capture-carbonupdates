import { $, esc, call, pinMap, store, govName } from '/js/common.js';
let pos = null; pinMap($('map'), null, (p) => { pos = p; });
const words = () => { $('consent-text').textContent = $('kind').value === 'cctv' ? 'The owner has agreed to share this camera, it points at a river, road, slope or land and not at homes, and people nearby are told it is there.' : 'The owner of this sensor has agreed to share its readings publicly.'; };
$('kind').onchange = words; words();
$('form').onsubmit = async (e) => {
  e.preventDefault(); $('err').textContent = '';
  try {
    const kind = $('kind').value, r = await call('/api/devices', { method: 'POST', body: { kind, name: $('name').value, owner: $('owner').value, contact: $('contact').value, consent: $('consent').checked, position: pos } });
    store.set(`cap:${r.id}`, r.token);
    const link = `/c/${r.id}#${r.token}`, o = location.origin;
    $('form').hidden = true; $('done').hidden = false;
    $('done').innerHTML = `<h2>${r.capture.status === 'needs_info' ? 'Connected, with one question left' : 'Connected'}</h2><p>${esc(govName(r.capture.localGov))}</p>
      <div><h3>Device key</h3><p class="soft">Shown once. Anyone with it can send as this device.</p><pre>${esc(r.key)}</pre></div>
      <div><h3>${kind === 'cctv' ? 'Send a still' : 'Send a reading'}</h3><pre>${esc(kind === 'cctv'
    ? `curl -X POST ${o}/api/feed/frame \\\n  -H "Authorization: Bearer ${r.key}" \\\n  -H "Content-Type: image/jpeg" --data-binary @still.jpg`
    : `curl -X POST ${o}/api/feed/readings \\\n  -H "Authorization: Bearer ${r.key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"water level (m)": 2.14}'`)}</pre>${kind === 'cctv' ? '<p class="soft">For an RTSP camera, run agents/camera_push.py on any computer next to it.</p>' : ''}</div>
      <p><a class="btn main" href="${link}">${r.capture.status === 'needs_info' ? 'Answer the question' : 'See its progress'}</a></p>`;
    scrollTo(0, 0);
  } catch (x) { $('err').textContent = x.message; }
};
