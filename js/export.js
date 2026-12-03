// ============================================================================
// NARIUS By Abhinash - Excel / CSV export helpers
// Uses SheetJS (loaded from CDN) when available. Falls back to CSV so an
// export never fails just because the CDN is blocked.
// ============================================================================

(function () {
  'use strict';

  function stamp() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function downloadCsv(filename, rows) {
    const csv = rows.map((row) => row.map((value) => {
      const text = String(value == null ? '' : value);
      return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    }).join(',')).join('\r\n');
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
  }

  // sheets: [{ name, rows: [[...]], widths?: [12, 20] }]
  function downloadXlsx(baseName, sheets) {
    const list = (sheets || []).filter((sheet) => sheet && sheet.rows && sheet.rows.length);
    if (!list.length) throw new Error('There is nothing to export.');

    if (typeof window.XLSX === 'undefined') {
      downloadCsv(baseName + '.csv', list[0].rows);
      return 'csv';
    }

    const workbook = window.XLSX.utils.book_new();
    list.forEach((sheet, index) => {
      const safeName = String(sheet.name || 'Sheet' + (index + 1)).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
      const worksheet = window.XLSX.utils.aoa_to_sheet(sheet.rows);
      if (sheet.widths) {
        worksheet['!cols'] = sheet.widths.map((width) => ({ wch: width }));
      }
      window.XLSX.utils.book_append_sheet(workbook, worksheet, safeName);
    });
    window.XLSX.writeFile(workbook, baseName + '.xlsx');
    return 'xlsx';
  }

  function inr(value) {
    const n = Number(value) || 0;
    return n.toFixed(2);
  }

  window.NariusExport = {
    downloadCsv,
    downloadXlsx,
    stamp,
    inr,
    saveBlob
  };
})();
