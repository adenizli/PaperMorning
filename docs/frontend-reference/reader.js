const progress = document.querySelector('.progress span');
const reading = document.querySelector('.reading');
const controls = Array.from(document.querySelectorAll('[data-size-change]'));
const sizeSteps = [1, 1.16, 1.32, 1.48];
const sectionLinks = Array.from(document.querySelectorAll('.section-links a'));
const sections = sectionLinks.map((link) => document.getElementById(link.hash.slice(1)));
let size = 1;

try {
  const savedSize = localStorage.getItem('papermorning-reading-size');
  if (savedSize !== null && /^[0-3]$/.test(savedSize)) size = Number(savedSize);
} catch {
  // Reading controls also work when browser storage is unavailable.
}

function applyReadingSize() {
  document.documentElement.style.setProperty('--size', sizeSteps[size] + 'rem');
  controls[0].disabled = size === 0;
  controls[1].disabled = size === sizeSteps.length - 1;
}

function updateReadingPosition() {
  const bounds = reading.getBoundingClientRect();
  const availableScroll = Math.max(1, bounds.height - window.innerHeight * 0.65);
  const read = Math.min(1, Math.max(0, -bounds.top / availableScroll));
  progress.style.width = read * 100 + '%';

  let current = null;
  for (const section of sections) {
    if (section.getBoundingClientRect().top <= window.innerHeight * 0.25) current = section.id;
  }
  for (const link of sectionLinks) {
    if (link.hash.slice(1) === current) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

if (reading) {
  applyReadingSize();
  for (const button of controls) {
    button.addEventListener('click', () => {
      size = Math.min(sizeSteps.length - 1, Math.max(0, size + Number(button.dataset.sizeChange)));
      applyReadingSize();
      updateReadingPosition();
      try {
        localStorage.setItem('papermorning-reading-size', String(size));
      } catch {
        // Leave the selected size active for the current page.
      }
    });
  }
  window.addEventListener('scroll', updateReadingPosition, { passive: true });
  window.addEventListener('resize', updateReadingPosition);
  window.addEventListener('load', updateReadingPosition);
  reading.addEventListener('toggle', updateReadingPosition, true);
}
