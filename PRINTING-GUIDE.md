# Printer setup guide — NARIUS By Abhinash

This guide explains how to get clean 58 mm and 80 mm bills and kitchen order
tickets (KOTs) out of a browser-based POS. It also explains the one thing the
browser cannot do, so there are no surprises at the counter.

## The honest limitation

A web page **cannot choose a physical printer silently**. For security reasons,
every browser shows a print dialog and the operator picks the printer (or
"Save as PDF") each time. The app therefore:

- prints the receipt from a dedicated receipt page;
- prints each KOT through a hidden same-origin iframe;
- waits for fonts, the logo and the QR image before opening the dialog.

If you need truly silent, printer-selected printing, use a desktop print agent
(for example Chrome with `--kiosk-printing` and a default printer, or a
third-party ESC/POS bridge). That is a machine-level setup, not something a
website is allowed to do.

## What you need

1. A thermal receipt printer with a Windows driver installed (58 mm or 80 mm).
2. Chrome or Edge on the counter machine (recommended).
3. The correct paper width configured in **Settings → Billing preferences**.

## First-time setup (Windows, Chrome or Edge)

1. Install the printer driver from the manufacturer. Set the paper width to
   **58 mm** or **80 mm** to match the physical roll.
2. Open the app, sign in, and print a test bill.
3. In the print dialog:
   - **Destination:** your thermal printer.
   - **Paper size:** the matching 58 mm / 80 mm roll (not A4).
   - **Margins:** None / Default.
   - **Scale:** 100% (do not use "Fit to page").
   - **Headers and footers:** off.
   - **Background graphics:** on (keeps rules and the logo box clean).
4. Save these as the dialog defaults where the browser offers it.

Chrome remembers the last used printer per origin in many builds, so the dialog
will usually open on the right printer after the first print.

## 58 mm vs 80 mm

| Paper | Printable width used by the app | Page margins |
|---|---|---|
| 80 mm | 72 mm content (80 mm page − 4 mm each side) | 0 in CSS, padding inside the receipt |
| 58 mm | 49 mm content (58 mm page − 4.5 mm each side) | 0 in CSS, padding inside the receipt |

The receipt CSS uses `box-sizing: border-box`, an explicit `@page { margin: 0 }`
and a fixed printable width. This is what stops the right edge from being
clipped and stops a second blank page from being produced. The PDF page height
is measured from the real content, so there is no long empty tail.

Set the width in **Settings → Billing preferences → Receipt width**. New bills
snapshot that width; old bills keep their original snapshot.

## Kitchen tickets (KOT)

- A KOT never contains prices.
- Each KOT has its own sequence (`KOT #1`, `KOT #2`, …) and a batch number for
  additional items on the same order.
- Reprints carry a **REPRINT** label and do not create a duplicate record.
- Sending the same cart twice is blocked by an in-flight lock plus a unique
  `client_token` in the database.
- The kitchen printer can be a different device from the counter printer: the
  KOT print dialog is separate. Put its name in
  **Settings → Kitchen printer label** for staff reference.

KOT modes in **Settings → Billing preferences**:

- **KOT first, then bill** — unsent items are sent to the kitchen before the
  bill is created.
- **KOT and bill together** — same flow, but intended for counters that print
  both at payment time.
- **KOT only** — the counter saves orders without a bill. Resume the order from
  **Orders** to finalize it later; the bill button is re-enabled for a resumed
  order.

## Logo on the printed bill

The logo is loaded from the business profile and converted to PNG through a
canvas before it reaches the PDF encoder. This handles PNG, JPG, JPEG, WebP and
transparency, and preserves the original aspect ratio inside a bounded box.

If a logo still does not appear:

1. Open **Business profile** and confirm the logo preview is visible.
2. Use a logo with a reasonable aspect ratio (roughly square to 3:1) and at
   least 300 px on the short side.
3. Avoid very wide banners with tiny text — they remain readable in the PDF but
   may be small on 58 mm paper.
4. Re-upload the logo if it was stored in an older format; new bills use the
   latest profile logo, while old bills keep their saved snapshot.
5. Run a hard refresh (Ctrl + Shift + R) after an app update so the service
   worker serves the current code.

## QR code

Each bill carries a QR code that opens the customer bill page. The page shows
only the bill preview, **DOWNLOAD BILL**, the café URL and **VIEW MENU**. The
caption is always **"Scan to view Bill and Menu"**.

- The QR encodes a 32-character random public token, never an internal ID.
- Customer phone numbers are not exposed on the public page.
- Set the café URL in **Settings → Café / menu URL**. If it is empty, the
  public page falls back to the configured default.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Right edge is cut off | Paper size must match the roll; margins None; scale 100%. |
| A blank second page prints | Update the app; current CSS avoids page-break tails. Check "Scale" is not above 100%. |
| Logo missing on paper but visible in PDF | Wait for the page to finish loading, then print again; the app waits for images, but a very slow network can outlast the timeout. |
| Receipt prints on A4 | Select the thermal printer and the correct paper size in the dialog. |
| KOT prints on the receipt printer | The KOT dialog is separate; choose the kitchen printer there once and the browser will usually remember it. |
| Text is tiny | Use 80 mm paper for the main receipt; 58 mm is intentionally compact. |
| Print dialog does not open | Allow pop-ups/printing for the site; the KOT uses a hidden iframe and needs no pop-up, but some locked-down browsers block `print()`. |

## PDF fallback

Every bill can be downloaded as a PDF from the success panel, Sales History or
the customer QR page. PDFs use `Rs.` instead of `₹` because jsPDF's built-in
fonts have no rupee glyph; the on-screen and thermal receipt use `₹`.
