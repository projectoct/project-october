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
    window.open(base + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
  }

  // Sends the secure bill link. The customer opens the real bill page, where
  // the PDF download and print options live.
  window.shareBillWhatsApp = function (phone, bill) {
    if (!bill || !bill.public_token) {
      throw new Error('This bill has no secure link yet.');
    }
    openWhatsApp(phone, messageFor(bill));
  };

  // Tries the native share sheet with the actual PDF file. If file sharing is
  // not available, the PDF is downloaded and the secure link is opened.
  window.shareBillPdf = async function (phone, bill) {
    if (!bill || !bill.public_token) throw new Error('This bill has no secure link yet.');
    let file = null;
    if (typeof window.billPdfBlob === 'function') {
      try {
        const blob = await window.billPdfBlob(bill, {
          width: Number(bill.business_snapshot && bill.business_snapshot.receipt_width) || 80
        });
        file = new File([blob], 'Bill-' + (bill.bill_no || '') + '.pdf', { type: 'application/pdf' });
      } catch (_) {
        file = null;
      }
    }

    if (file && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
      try {
        await navigator.share({
          files: [file],
          title: 'Bill No. ' + bill.bill_no,
          text: 'Your bill from ' + ((bill.business_snapshot || {}).business_name || 'NARIUS')
        });
        return { shared: 'file' };
      } catch (_) {}
    }

    if (file) {
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    }
    openWhatsApp(phone, messageFor(bill));
    return { shared: 'link', downloaded: Boolean(file) };
  };

  window.copyBillLink = async function (bill) {
    const url = billLink(bill);
    try {
      await navigator.clipboard.writeText(url);
      return url;
    } catch (_) {
      window.prompt('Copy this bill link:', url);
      return url;
    }
  };

  window.buildBillMessage = messageFor;
})();
