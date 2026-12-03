// ============================================================================
// NARIUS By Abhinash - PDF invoice
//
// The logo is normalised through a canvas before it reaches jsPDF. That is the
// actual fix for the "logo missing on printed bills" bug: jsPDF only embeds
// PNG/JPEG reliably, while business logos may be WebP (or a raw blob URL).
// Every format is therefore decoded by the browser and re-encoded as PNG,
// preserving the original aspect ratio. Page height is measured from the real
// content, so 58mm/80mm receipts never print a long empty tail.
//
// jsPDF core fonts have no rupee glyph, so the PDF uses "Rs." while the
// on-screen/thermal receipt uses the rupee symbol.
// ============================================================================

(function () {
  'use strict';

  const PT_TO_MM = 0.3528;
  const PAPER = {
    58: { width: 58, margin: 5 },
    80: { width: 80, margin: 4 }
  };

  function money(value) {
    const n = Number(value) || 0;
    return (n < 0 ? '-Rs. ' : 'Rs. ') + Math.abs(n).toFixed(2);
  }

  function esc(value) {
    return String(value == null ? '' : value);
  }

  function paymentLabel(method) {
    const map = { cash: 'Cash', upi: 'Bank / UPI', card: 'Card', credit: 'Credit / Udhar', split: 'Split payment', other: 'Other' };
    return map[method] || (method ? method.charAt(0).toUpperCase() + method.slice(1) : 'Cash');
  }

  function orderTypeLabel(type) {
    if (type === 'dine_in') return 'Dine-in';
    if (type === 'takeaway') return 'Takeaway';
    return '';
  }

  function normalize(bill, profile) {
    const business = Object.assign({}, (bill.business_snapshot || bill.business || {}));
    if (profile) {
      // New bills keep a snapshot, but a fresh profile logo/brand is preferred
      // when the caller passes the owner's current profile.
      if (profile.business_name) business.business_name = profile.business_name;
      if (profile.business_address) business.business_address = profile.business_address;
      if (profile.business_phone) business.business_phone = profile.business_phone;
      if (profile.business_email) business.business_email = profile.business_email;
      if (profile.gst_number) business.gst_number = profile.gst_number;
      if (profile.business_logo_url) business.business_logo_url = profile.business_logo_url;
      if (profile.tax_name) business.tax_name = profile.tax_name;
      if (profile.receipt_width) business.receipt_width = profile.receipt_width;
      if (profile.show_qr != null) business.show_qr = profile.show_qr;
    }
    // The credit line is mandatory and never editable.
    business.bill_footer = 'Powered via NARIUS By Abhinash';
    return {
      business,
      bill_no: bill.bill_no != null ? bill.bill_no : bill.bill_number,
      token_no: bill.token_no != null ? bill.token_no : null,
      business_date: bill.business_date || null,
      created_at: bill.created_at || bill.bill_date || new Date().toISOString(),
      customer_name: bill.customer_name || 'Walk-in',
      customer_phone: bill.customer_phone || '',
      order_type: bill.order_type || null,
      table_no: bill.table_no || '',
      items: bill.items || [],
      subtotal: Number(bill.subtotal) || 0,
      discount: Number(bill.discount_amount) || 0,
      tax: Number(bill.tax_amount) || 0,
      total: Number(bill.total_amount) || 0,
      payment_method: bill.payment_method || 'cash',
      payment_status: bill.payment_status || 'paid',
      payments: bill.payments || [],
      token: bill.public_token || '',
      notes: bill.notes || bill.kitchen_notes || '',
      voided_at: bill.voided_at || null,
      version: Number(bill.version) || 1
    };
  }

  // ---------------------------------------------------------------- images

  function loadImageElement(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image could not be loaded.'));
      img.src = url;
    });
  }

  async function fetchBlobUrl(url) {
    const response = await fetch(url, { mode: 'cors', cache: 'force-cache' });
    if (!response.ok) throw new Error('Image request failed.');
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  }

  // Returns { dataUrl, width, height } where width/height are the natural
  // pixel dimensions, so the caller can keep the aspect ratio.
  async function normaliseImage(url, maxPixel) {
    if (!url) return null;
    let objectUrl = null;
    try {
      let img;
      try {
        img = await loadImageElement(url);
      } catch (_) {
        objectUrl = await fetchBlobUrl(url);
        img = await loadImageElement(objectUrl);
      }
      const naturalW = img.naturalWidth || img.width || 0;
      const naturalH = img.naturalHeight || img.height || 0;
      if (!naturalW || !naturalH) return null;

      const limit = maxPixel || 640;
      const scale = Math.min(1, limit / Math.max(naturalW, naturalH));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(naturalW * scale));
      canvas.height = Math.max(1, Math.round(naturalH * scale));
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return {
        dataUrl: canvas.toDataURL('image/png'),
        width: naturalW,
        height: naturalH
      };
    } catch (_) {
      return null;
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  function publicBillUrl(token) {
    if (!token) return '';
    return new URL('bill.html?token=' + encodeURIComponent(token), location.href).href;
  }

  async function qrDataUrl(token) {
    if (!token || !window.NariusQR || typeof window.NariusQR.toDataURL !== 'function') return null;
    try {
      return await window.NariusQR.toDataURL(publicBillUrl(token), {
        margin: 1,
        size: 640,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#FFFFFF' }
      });
    } catch (_) {
      return null;
    }
  }

  // ----------------------------------------------------------------- build

  async function build(bill, options) {
    if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('PDF library not loaded.');
    const opts = options || {};
    const data = normalize(bill, opts.profile);
    const requested = Number(opts.width) || Number(data.business.receipt_width) || 80;
    const widthKey = requested <= 60 ? 58 : 80;
    const paper = PAPER[widthKey];
    const W = paper.width;
    const margin = paper.margin;
    const contentWidth = W - margin * 2;
    const logoBox = widthKey === 58 ? 17 : 22;

    const [logo, qr] = await Promise.all([
      normaliseImage(data.business.business_logo_url, 640),
      qrDataUrl(data.token)
    ]);

    // A tiny measuring document. Fonts are jsPDF core fonts, so they are
    // available synchronously; only the logo/QR images need awaiting (above).
    const measure = new window.jspdf.jsPDF({ unit: 'mm', format: [W, 400] });

    function wrap(text, size, style) {
      measure.setFont('helvetica', style || 'normal');
      measure.setFontSize(size);
      return measure.splitTextToSize(esc(text), contentWidth);
    }

    function fitRight(leftText, rightText, size, style) {
      measure.setFont('helvetica', style || 'normal');
      measure.setFontSize(size);
      const rightW = measure.getTextWidth(rightText);
      const budget = contentWidth - rightW - 2.2;
      if (budget <= 4) return rightText;
      let text = leftText;
      while (text.length > 1 && measure.getTextWidth(text) > budget) text = text.slice(0, -1);
      if (text !== leftText) text = text.slice(0, -1) + '…';
      return text;
    }

    function layout(doc) {
      let y = margin;
      const fontLine = (size) => size * PT_TO_MM * 1.2;

      function text(value, o) {
        const opt = o || {};
        const size = opt.size || 8;
        const style = opt.style || 'normal';
        const align = opt.align || 'left';
        const color = opt.color || [20, 20, 20];
        const lines = wrap(value, size, style);
        lines.forEach((line) => {
          const h = fontLine(size);
          if (doc) {
            doc.setFont('helvetica', style);
            doc.setFontSize(size);
            doc.setTextColor(color[0], color[1], color[2]);
            const x = align === 'center' ? W / 2 : align === 'right' ? W - margin : margin;
            doc.text(line, x, y + h * 0.78, { align });
          }
          y += h;
        });
        y += opt.gap != null ? opt.gap : 0.8;
      }

      function row(left, right, o) {
        const opt = o || {};
        const size = opt.size || 8;
        const h = fontLine(size);
        if (doc) {
          doc.setFont('helvetica', opt.style || 'normal');
          doc.setFontSize(size);
          doc.setTextColor(20, 20, 20);
          doc.text(esc(fitRight(String(left), String(right), size, opt.style)), margin, y + h * 0.78);
          doc.setFont('helvetica', opt.rightStyle || opt.style || 'normal');
          doc.text(esc(right), W - margin, y + h * 0.78, { align: 'right' });
        }
        y += h + (opt.gap != null ? opt.gap : 0.6);
      }

      function divider(gap, color) {
        if (doc) {
          doc.setDrawColor((color && color[0]) || 170, (color && color[1]) || 170, (color && color[2]) || 170);
          doc.setLineWidth(0.15);
          doc.line(margin, y, W - margin, y);
        }
        y += 1.4 + (gap || 0);
      }

      const business = data.business;
      const is58 = widthKey === 58;
      const base = is58 ? 7.6 : 8.2;
      const small = is58 ? 6.8 : 7.3;
      const businessName = String(business.business_name || '').trim();
      const contact = [business.business_phone, business.business_email]
        .map((v) => String(v || '').trim()).filter(Boolean).join('  |  ');
      const hasIdentity = Boolean(logo || businessName || business.business_address || contact || business.gst_number);

      // Logo: keep the real aspect ratio inside a bounding box.
      if (logo) {
        const maxW = contentWidth * 0.6;
        const maxH = logoBox;
        const ratio = logo.width / logo.height;
        let drawW = maxW;
        let drawH = drawW / ratio;
        if (drawH > maxH) {
          drawH = maxH;
          drawW = drawH * ratio;
        }
        if (doc) {
          try {
            doc.addImage(logo.dataUrl, 'PNG', (W - drawW) / 2, y, drawW, drawH, undefined, 'FAST');
          } catch (_) {}
        }
        y += drawH + 2.2;
      }

      if (businessName) {
        text(businessName, {
          size: is58 ? 10 : 11.4, style: 'bold', align: 'center', gap: 0.4
        });
      }
      if (business.business_address) {
        text(business.business_address, { size: small, align: 'center', color: [75, 75, 75], gap: 0.2 });
      }
      if (contact) text(contact, { size: small, align: 'center', color: [75, 75, 75], gap: 0.2 });
      if (business.gst_number) {
        text('GSTIN: ' + business.gst_number, { size: small, align: 'center', color: [75, 75, 75], gap: 0.4 });
      }

      if (hasIdentity) divider(0.5, [90, 90, 90]);

      if (data.voided_at) {
        text('CANCELLED BILL', { size: is58 ? 9 : 10, style: 'bold', align: 'center', color: [90, 90, 90], gap: 0.3 });
      }

      const dateText = new Date(data.created_at).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
      });

      // Token and bill number get the same boxed treatment as the thermal bill.
      const tokenText = data.token_no != null && data.token_no !== ''
        ? String(data.token_no).padStart(3, '0')
        : '';
      const boxH = is58 ? 11.4 : 12.6;
      const tokenW = tokenText ? (is58 ? 20 : 24) : 0;
      if (doc) {
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.35);
        doc.rect(margin, y, contentWidth, boxH);
        if (tokenW) {
          doc.line(margin + tokenW, y, margin + tokenW, y + boxH);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(40, 40, 40);
          doc.setFontSize(5.8);
          doc.text('TOKEN', margin + tokenW / 2, y + 3.4, { align: 'center' });
          doc.setTextColor(0, 0, 0);
          doc.setFontSize(is58 ? 12 : 14);
          doc.text(tokenText, margin + tokenW / 2, y + boxH - 2.4, { align: 'center' });
        }
        const billRight = W - margin - 2.2;
        doc.setTextColor(40, 40, 40);
        doc.setFontSize(5.8);
        doc.text('BILL NO.', billRight, y + 3.4, { align: 'right' });
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(is58 ? 11 : 13);
        doc.text('#' + String(data.bill_no == null ? '' : data.bill_no), billRight, y + boxH - 2.4, { align: 'right' });
      }
      y += boxH + 1.8;

      row('Date', dateText, { size: base, gap: 0.4 });
      const typeLabel = orderTypeLabel(data.order_type);
      if (typeLabel) {
        row('Order', typeLabel + (data.table_no ? ' · Table ' + data.table_no : ''), { size: base, gap: 0.3 });
      }
      if (data.customer_name && data.customer_name !== 'Walk-in') {
        row('Customer', data.customer_name, { size: base, gap: 0.3 });
      }
      if (data.customer_phone) row('Phone', data.customer_phone, { size: base, gap: 0.4 });

      divider(0.6);

      // Items
      data.items.forEach((item) => {
        const name = esc(item.product_name) + (item.variant_name ? ' (' + esc(item.variant_name) + ')' : '');
        text(name, { size: is58 ? 7.8 : 8.3, style: 'bold', gap: 0.1 });
        const qty = Number(item.quantity) || 0;
        const unit = Number(item.unit_price) || 0;
        row(qty + ' x ' + money(unit), money(item.total), { size: is58 ? 7.3 : 7.8, gap: 0.15 });
        (item.addons || []).forEach((addon) => {
          text('+ ' + esc(addon.option || addon.name) + '  ' + money(addon.price),
            { size: is58 ? 6.2 : 6.5, color: [95, 95, 95], gap: 0.1 });
        });
        y += 1;
      });

      divider(0.6);

      row('Subtotal', money(data.subtotal), { size: base, gap: 0.3 });

      // GST breakdown by rate (from the saved line snapshots).
      const taxBuckets = {};
      data.items.forEach((item) => {
        const rate = Number(item.tax_rate) || 0;
        const amount = Number(item.tax_amount) || 0;
        if (amount > 0) taxBuckets[rate] = (taxBuckets[rate] || 0) + amount;
      });
      const taxName = business.tax_name || 'GST';
      const bucketKeys = Object.keys(taxBuckets).sort((a, b) => Number(a) - Number(b));
      if (bucketKeys.length) {
        bucketKeys.forEach((rate) => {
          row(taxName + ' ' + Number(rate).toFixed(rate % 1 ? 2 : 0) + '%', money(taxBuckets[rate]), {
            size: small, gap: 0.2
          });
        });
      } else if (data.tax > 0) {
        row(taxName, money(data.tax), { size: base, gap: 0.3 });
      }

      if (data.discount > 0) row('Discount', '-' + money(data.discount), { size: base, gap: 0.3 });

      divider(0.4, [90, 90, 90]);
      row('TOTAL', money(data.total), { size: is58 ? 9.6 : 10.6, style: 'bold', gap: 0.4 });

      // Payments
      const payments = data.payments || [];
      const methods = payments.length ? payments : [{ method: data.payment_method, amount: data.total }];
      const paid = payments.filter((p) => p.method !== 'credit')
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      const balance = Math.max(0, data.total - paid);

      row('Payment', paymentLabel(data.payment_method) +
        (data.payment_status && data.payment_status !== 'paid' ? ' (' + data.payment_status + ')' : ''),
        { size: base, gap: 0.25 });

      if (methods.length > 1) {
        methods.forEach((p) => {
          const sheet = p.method === 'credit' ? ' (credit)' : '';
          row('  ' + paymentLabel(p.method) + sheet, money(p.amount), { size: small, gap: 0.15 });
        });
      }
      if (balance > 0.009) {
        row('Paid', money(paid), { size: base, gap: 0.2 });
        row('Balance', money(balance), { size: base, style: 'bold', gap: 0.3 });
      }

      if (data.notes) text('Note: ' + data.notes, { size: small, color: [90, 90, 90], gap: 0.3 });
      if (data.voided_at) {
        text('Cancelled: ' + new Date(data.voided_at).toLocaleString('en-IN', {
          day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
        }), { size: small, color: [110, 110, 110], gap: 0.2 });
      }

      divider(0.6);

      if (qr && business.show_qr !== false) {
        const size = is58 ? 19 : 23;
        if (doc) {
          try { doc.addImage(qr, 'PNG', (W - size) / 2, y, size, size, undefined, 'FAST'); } catch (_) {}
        }
        y += size + 1;
        text('Scan to view Bill and Menu', { size: small, align: 'center', color: [60, 60, 60], gap: 0.2 });
      }

      text('Powered via NARIUS By Abhinash', {
        size: is58 ? 5.8 : 6.2, align: 'center', color: [145, 145, 145], gap: 0
      });
      if (data.version > 1) {
        text('Revised bill · Version ' + data.version, {
          size: 5.6, align: 'center', color: [150, 150, 150], gap: 0
        });
      }

      return y + margin;
    }

    const height = Math.max(layout(null), widthKey === 58 ? 80 : 100);
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: [W, height], orientation: 'portrait' });
    doc.setProperties({
      title: 'Bill ' + (data.bill_no || ''),
      subject: data.business.business_name || 'NARIUS By Abhinash',
      creator: 'NARIUS By Abhinash'
    });
    layout(doc);

    const businessName = String(data.business.business_name || 'NARIUS')
      .replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
    return { doc, filename: (businessName || 'NARIUS') + '-Bill-' + data.bill_no + '.pdf' };
  }

  window.generatePDFInvoice = async function (bill, options) {
    const { doc, filename } = await build(bill, options);
    doc.save(filename);
    return doc;
  };

  window.buildBillPdf = build;

  window.billPdfBlob = async function (bill, options) {
    const { doc } = await build(bill, options);
    return doc.output('blob');
  };

  window.billPublicUrl = publicBillUrl;
})();
