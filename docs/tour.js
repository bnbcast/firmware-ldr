'use strict';

/**
 * Lightweight zero-dependency Interactive Guided Tour ("Tur Panduan Cara Pakai")
 * Highlights key SolarTracker Dashboard & 3D/2D Twin controls step by step.
 */

const TOUR_STEPS = [
  {
    selector: '#connPill',
    tab: 'live',
    title: '1. Cek Status Koneksi Alat',
    body: 'Pastikan status menunjukkan terhubung via MQTT atau USB Serial. Jika hijau, data sensor dan servo sedang masuk secara real-time.'
  },
  {
    selector: '.nav-tabs',
    tab: 'live',
    title: '2. Navigasi 5 Halaman Utama',
    body: 'Pindah cepat antara Monitor Live, Analitik Energi, Serial & Log, Checklist Uji, serta tampilan 3D & Assembly.'
  },
  {
    selector: '[data-view="energy"]',
    tab: 'energy',
    title: '3. Pantau Energi & Efisiensi',
    body: 'Tab ini menampilkan produksi panel surya (PV), konsumsi beban 12V, baterai UPS, serta riwayat multi-rentang (1 menit hingga 30 hari).'
  },
  {
    selector: '#rig2dViewModeBar',
    tab: 'twin3d',
    title: '4. Buka Assembly Instructions & Assembly Simulator',
    body: 'Gunakan tombol 3D, Assembly Instructions, atau Split 3D+Guide untuk melihat instruksi rakit bergaya IKEA dan merangkai kabel secara interaktif di Assembly Simulator.'
  },
  {
    selector: '#rig3dStageBar',
    tab: 'twin3d',
    title: '5. Ikuti Tahap Rakit c1/8 sampai c8/8',
    body: 'Tekan Mundur/Lanjut untuk mempelajari urutan perakitan kabel dari Rig Dasar (c1) hingga Dual INA219 + Dual XL4015 (c8), lengkap dengan Undo/Redo.'
  }
];

function createTourDom() {
  let root = document.getElementById('stTourOverlay');
  if (root) return root;
  root = document.createElement('div');
  root.id = 'stTourOverlay';
  root.className = 'st-tour-overlay';
  root.innerHTML = `
    <div id="stTourHighlight" class="st-tour-highlight"></div>
    <div id="stTourCard" class="st-tour-card" role="dialog" aria-modal="true">
      <div class="st-tour-step" id="stTourStep"></div>
      <h4 class="st-tour-title" id="stTourTitle"></h4>
      <p class="st-tour-body" id="stTourBody"></p>
      <div class="st-tour-actions">
        <button id="stTourClose" class="btn btn-secondary" type="button">Tutup</button>
        <div class="st-tour-nav">
          <button id="stTourPrev" class="btn btn-secondary" type="button">‹ Sebelumnya</button>
          <button id="stTourNext" class="btn btn-primary" type="button">Lanjut ›</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  return root;
}

function initGuidedTour() {
  const trigger = document.getElementById('btnGuidedTour');
  if (!trigger) return;

  let idx = 0;
  let active = false;

  const showStep = (nextIdx) => {
    idx = Math.max(0, Math.min(TOUR_STEPS.length - 1, nextIdx));
    const step = TOUR_STEPS[idx];
    const overlay = createTourDom();
    overlay.style.display = 'block';
    active = true;

    if (step.tab) {
      const tabBtn = document.querySelector(`.nav-tab[data-view="${step.tab}"]`);
      if (tabBtn && !tabBtn.classList.contains('active')) tabBtn.click();
    }

    setTimeout(() => {
      const target = document.querySelector(step.selector);
      const hi = document.getElementById('stTourHighlight');
      const card = document.getElementById('stTourCard');
      document.getElementById('stTourStep').textContent = `Langkah ${idx + 1} dari ${TOUR_STEPS.length}`;
      document.getElementById('stTourTitle').textContent = step.title;
      document.getElementById('stTourBody').textContent = step.body;
      document.getElementById('stTourPrev').disabled = idx === 0;
      document.getElementById('stTourNext').textContent = idx === TOUR_STEPS.length - 1 ? 'Selesai' : 'Lanjut ›';

      if (target) {
        const r = target.getBoundingClientRect();
        hi.style.display = 'block';
        hi.style.left = `${Math.max(4, r.left - 6)}px`;
        hi.style.top = `${Math.max(4, r.top - 6)}px`;
        hi.style.width = `${Math.max(24, r.width + 12)}px`;
        hi.style.height = `${Math.max(24, r.height + 12)}px`;

        const cardW = 340;
        const left = Math.min(window.innerWidth - cardW - 16, Math.max(16, r.left));
        const belowTop = r.bottom + 14;
        const top = (belowTop + 190 < window.innerHeight) ? belowTop : Math.max(16, r.top - 195);
        card.style.left = `${left}px`;
        card.style.top = `${top}px`;
      } else {
        hi.style.display = 'none';
        card.style.left = '50%';
        card.style.top = '50%';
      }
    }, 80);
  };

  const closeTour = () => {
    active = false;
    const overlay = document.getElementById('stTourOverlay');
    if (overlay) overlay.style.display = 'none';
  };

  trigger.addEventListener('click', () => showStep(0));
  document.addEventListener('click', (ev) => {
    if (!active) return;
    if (ev.target.id === 'stTourClose' || ev.target.id === 'stTourOverlay') closeTour();
    if (ev.target.id === 'stTourPrev') showStep(idx - 1);
    if (ev.target.id === 'stTourNext') {
      if (idx >= TOUR_STEPS.length - 1) closeTour();
      else showStep(idx + 1);
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (active && ev.key === 'Escape') closeTour();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initGuidedTour);
} else {
  initGuidedTour();
}
