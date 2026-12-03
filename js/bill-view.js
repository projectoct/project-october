// ============================================================================
// NARIUS By Abhinash - customer bill page
//
// This page is intentionally a leaf: one bill, one download button, the cafe
// link and the menu button. No dashboard, navigation, login or settings are
// ever exposed here. The token is a 32-character random public token; internal
// bill IDs and customer phone numbers never reach the browser.
// ============================================================================

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const token = String(params.get('token') || '').trim();
  let data = null;

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fail(message) {
    const receipt = $('receipt');
    if (receipt) receipt.innerHTML = '<div class="customer-bill-error"><h1>Bill unavailable</h1><p>' + esc(message) + '</p></div>';
    const button = $('download-bill');
    if (button) button.disabled = true;
    const error = $('bill-error');
    if (error) {
      error.hidden = false;
      error.textContent = message;
    }
  }

  function safeUrl(value, fallback) {
    try {
      const url = new URL(String(value || ''), location.href);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (_) {}
    return fallback;
  }

  function displayUrl(value) {
    try {
      const url = new URL(value);
      return url.host.replace(/^www\./, '') + (url.pathname !== '/' ? url.pathname.replace(/\/$/, '') : '');
    } catch (_) {
      return String(value || '');
    }
  }

  function render(bill) {
    data = bill;
    const business = bill.business || {};
    const width = Number(business.receipt_width) === 58 ? 58 : 80;
    const businessName = String(business.business_name || '').trim();
    document.title = 'Bill No. ' + bill.bill_no + (businessName ? ' - ' + businessName : '');

    const wrap = $('receipt');
    wrap.innerHTML = window.NariusReceipt.html({ ...bill, business }, { width, token });
    window.NariusReceipt.paintQr(wrap, token);

    const button = $('download-bill');
    if (button) button.disabled = false;

    const cafeUrl = safeUrl(bill.cafe_menu_url, 'https://greatbelgiumwaffle.netlify.app/');
    const cafeLink = $('cafe-url');
    const menuLink = $('view-menu');
    if (cafeLink) {
      cafeLink.href = cafeUrl;
      cafeLink.textContent = displayUrl(cafeUrl);
    }
    if (menuLink) menuLink.href = cafeUrl;

    if (params.get('print') === '1') autoPrint(wrap);
  }

  // Thermal printing is triggered from a normal page, not an iframe with a
  // tight timer: every image (logo, QR) and the fonts must be painted first or
  // the printed copy can miss the logo.
  async function autoPrint(root) {
    const images = Array.from(root.querySelectorAll('img'));
    await Promise.all(images.map((img) => (img.complete && img.naturalWidth
      ? Promise.resolve()
      : new Promise((resolve) => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 4000);
        }))));
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
    } catch (_) {}
    setTimeout(() => {
      try { window.print(); } catch (_) {}
    }, 250);
  }

  async function download() {
    if (!data) return;
    const button = $('download-bill');
    if (button) {
      button.disabled = true;
      button.dataset.label = button.textContent;
      button.textContent = 'Preparing PDF…';
    }
    try {
      const businessName = String((data.business && data.business.business_name) || '')
        .replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
      const filename = (businessName || 'NARIUS') + '-Bill-' + data.bill_no + '.pdf';
      const width = Number(data.business && data.business.receipt_width) === 58 ? 58 : 80;
      const { doc } = await window.buildBillPdf({ ...data, public_token: token }, { width });
      doc.save(filename);
    } catch (error) {
      const el = $('bill-error');
      if (el) {
        el.hidden = false;
        el.textContent = 'Could not create the PDF: ' + (error.message || 'please try again.');
      }
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = button.dataset.label || 'DOWNLOAD BILL';
      }
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    $('download-bill')?.addEventListener('click', download);

    if (!token) {
      fail('This bill link is missing its access token. Use the QR code printed on your receipt.');
      return;
    }
    if (!window.supabaseClient) {
      fail('Could not connect. Check your internet connection and reload this page.');
      return;
    }
    try {
      const bill = await window.db.getPublicBill(token);
      if (!bill) throw new Error('This bill link is invalid or no longer available.');
      render(bill);
    } catch (error) {
      fail(error.message || 'This bill could not be loaded.');
    }
  });
})();
