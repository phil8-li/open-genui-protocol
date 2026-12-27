const root = document.documentElement;
const $ = selector => document.querySelector(selector);
const nav = $('.nav');
const hero = $('#top');
const footer = $('footer');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const theme = $('#theme-toggle');
const shaders = import('./shader.js').catch(() => null);
const fontsReady = document.fonts.ready;
const visualReady = shaders.then(module => module?.visualReady);
Promise.all([fontsReady, visualReady]).then(() => root.classList.add('ready'));
Promise.all([import('./studio.js'), import('./intelligent-ui.js')]).then(() => root.classList.remove('unavailable')).catch(error => {
  root.classList.add('unavailable');
  console.error(error);
});

function position() {
  const rect = footer.getBoundingClientRect();
  const visible = hero.getBoundingClientRect().bottom <= 1 && rect.top > 64;
  if (nav.inert === visible) {
    nav.inert = !visible;
    nav.dataset.visible = String(visible);
  }
  const distance = reduced.matches ? 0 : Math.min(1, Math.max(0, (rect.bottom - innerHeight) / rect.height));
  footer.style.setProperty('--shift', `${distance * 30}px`);
}
position();
addEventListener('scroll', position, { passive: true });
new ResizeObserver(position).observe(document.body);
reduced.addEventListener('change', position);
$('.nav .brand').onclick = () => $('#title').focus({ preventScroll: true });
addEventListener('keydown', e => { if (e.key === 'Tab') root.style.scrollBehavior = 'auto'; });
for (const type of ['wheel', 'pointerdown']) {
  addEventListener(type, () => root.style.removeProperty('scroll-behavior'), { passive: true });
}
function recolor() {
  const dark = root.dataset.theme === 'dark';
  theme.setAttribute('aria-pressed', String(dark));
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    if (bg) meta.setAttribute('content', bg);
  }
  shaders.then(module => module?.retint());
}
recolor();
theme.onclick = () => {
  root.classList.add('theme-switching');
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('genui-theme', root.dataset.theme); } catch {}
  recolor();
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
};
for (const button of document.querySelectorAll('[data-color]')) {
  button.onclick = () => {
    root.dataset.accent = button.dataset.color;
    for (const b of document.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b === button));
    recolor();
  };
}
let timer;
for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = async () => {
    const icon = button.querySelector('use');
    try {
      await navigator.clipboard.writeText(button.previousElementSibling.textContent);
      icon.setAttribute('href', '#icon-check');
      $('#copied').textContent = 'Commands copied. ';
      setTimeout(() => icon.setAttribute('href', '#icon-copy'), 1800);
    } catch {
      $('#copied').textContent = 'Select the commands to copy them manually. ';
    }
    clearTimeout(timer);
    timer = setTimeout(() => { $('#copied').textContent = ''; }, 2400);
  };
}

const loadTrack = () => {
  const mod = './' + 'track.js';
  import(mod).then(m => m.initTracking?.()).catch(() => {});
};
if (document.readyState === 'complete') loadTrack();
else addEventListener('load', loadTrack, { once: true });
