// ============================================================================
// NARIUS By Abhinash - secure bill sharing
// Customers receive the secure bill page (and can download the PDF there).
// A plain-text invoice is never sent as a substitute for the real bill.
// ============================================================================

(function () {
  'use strict';

  function money(value) {
    const n = Number(value) || 0;
    return (n < 0 ? '-₹' : '₹') + Math.abs(n).toFixed(2);
  }

  function digits(value) {
    let d = String(value || '').replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return d;
  }

  function billLink(bill) {
    if (window.billPublicUrl) return window.billPublicUrl(bill.public_token);
    return new URL('bill.html?token=' + encodeURIComponent(bill.public_token || ''), location.href).href;
  }

  function messageFor(bill) {
    const business = bill.business_snapshot || bill.business || {};
    const name = business.business_name || 'NARIUS By Abhinash';
    return '*' + name + '*' + '\n' +
      'Bill No. ' + (bill.bill_no != null ? bill.bill_no : bill.bill_number) + '\n' +
      'Total: ' + money(bill.total_amount) + '\n\n' +
      'View and download your bill here:\n' + billLink(bill);
  }

  function openWhatsApp(phone, text) {
    const number = digits(phone);
    const base = number.length >= 10 ? 'https://wa.me/91' + number : 'https://wa.me/';
    const popup = window.open(base + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
    return Boolean(popup);
  }

  // Sends the secure bill link. The customer opens the real bill page, where
  // the PDF download and print options live.
  window.shareBillWhatsApp = function (phone, bill) {
    if (!bill || !bill.public_token) {
      throw new Error('This bill has no secure link yet.');
    }
    return { shared: 'link', linkOpened: openWhatsApp(phone, messageFor(bill)) };
  };

  // Tries the native share sheet with the actual PDF file. When file sharing is
  // unavailable the PDF is downloaded and the secure link is opened instead.
  // The return value states exactly what happened so the caller never claims a
  // PDF was sent when only a link went out.
  window.shareBillPdf = async function (phone, bill) {
    if (!bill || !bill.public_token) throw new Error('This bill has no secure link yet.');

    let file = null;
    let pdfError = null;
    if (typeof window.billPdfBlob !== 'function') {
      pdfError = 'PDF generator did not load.';
    } else {
      try {
        const snapshot = bill.business_snapshot || {};
        const blob = await window.billPdfBlob(bill, {
          width: Number(snapshot.receipt_width) || 80,
          profile: snapshot
        });
        file = new File([blob], 'Bill-' + (bill.bill_no || 'bill') + '.pdf', { type: 'application/pdf' });
      } catch (error) {
        pdfError = (error && error.message) || 'Could not build the PDF.';
        file = null;
      }
    }

    if (file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'Bill No. ' + (bill.bill_no || ''),
          text: 'Your bill from ' + (((bill.business_snapshot || {}).business_name) || 'NARIUS By Abhinash')
        });
        return { shared: 'file', downloaded: false, pdfError: null };
      } catch (error) {
        // A cancelled share sheet is not a failure; do not open WhatsApp over it.
        if (error && error.name === 'AbortError') {
          return { shared: 'cancelled', downloaded: false, pdfError: null };
        }
        pdfError = pdfError || (error && error.message) || 'File sharing failed.';
      }
    }

    let downloaded = false;
    if (file) {
      try {
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        downloaded = true;
      } catch (error) {
        pdfError = pdfError || (error && error.message) || 'The PDF could not be downloaded.';
      }
    }

    const linkOpened = openWhatsApp(phone, messageFor(bill));
    return { shared: 'link', downloaded, linkOpened, pdfError };
  };

  window.copyBillLink = async function (bill) {
    const url = billLink(bill);
    try {
      await navigator.clipboard.writeText(url);
      return url;
    } catch (_) {
      // Clipboard access can be blocked; fall back to a hidden textarea so the
      // link is still copyable without a native browser prompt.
      const input = document.createElement('textarea');
      input.value = url;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed';
      input.style.top = '-1000px';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      try { document.execCommand('copy'); } catch (__) {}
      input.remove();
      return url;
    }
  };

  window.buildBillMessage = messageFor;
})();
