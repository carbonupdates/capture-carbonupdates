// "Install" button. Android offers a prompt; on iPhone the person adds it from the Share menu.
import { $ } from '/js/common.js';
import { t } from '/js/words.js';
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
const b = $('install'), installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let ask = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e; b.hidden = false; });
addEventListener('appinstalled', () => { b.hidden = true; });
if (ios && !installed) b.hidden = false;
b.onclick = async () => {
  if (ask) { ask.prompt(); await ask.userChoice; ask = null; b.hidden = true; return; }
  $('install-how').textContent = t('Tap the Share button, then “Add to Home Screen”.'); $('install-how').hidden = !$('install-how').hidden;
};
