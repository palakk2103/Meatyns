import { jsPDF } from 'jspdf';
import { getOrderBillExtraRows } from '@/shared/utils/orderBill';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatMoney(amount) {
    return `Rs. ${Number(amount || 0).toFixed(2)}`;
}

/**
 * Opens a clean print-ready invoice window and triggers the browser print dialog
 * (works with both A4 and thermal receipt printers).
 */
export function printSellerOrderBill(order) {
    if (!order) return false;
    const printWin = window.open('', '_blank', 'width=800,height=900');
    if (!printWin) return false;

    const extraRows = order.bill ? getOrderBillExtraRows(order.bill) : [];
    const itemsHtml = (order.items || [])
        .map((item) => {
            const isUnavailable = item.status === 'UNAVAILABLE';
            const lineTotal = isUnavailable ? 0 : Number(item.price || 0) * Number(item.qty || 0);
            return `
                <tr class="${isUnavailable ? 'unavailable' : ''}">
                    <td>
                        ${escapeHtml(item.name)}
                        ${isUnavailable ? '<span class="tag">OUT OF STOCK</span>' : ''}
                    </td>
                    <td class="num">${Number(item.qty || 0)}</td>
                    <td class="num">₹${Number(item.price || 0).toFixed(2)}</td>
                    <td class="num">₹${lineTotal.toFixed(2)}</td>
                </tr>
            `;
        })
        .join('');

    const extraHtml = extraRows
        .map(
            (row) => `
            <div class="summary-row">
                <span>${escapeHtml(row.label)}</span>
                <span>${escapeHtml(row.sign)}₹${Number(row.amount || 0).toFixed(2)}</span>
            </div>
        `,
        )
        .join('');

    const html = `<!doctype html>
<html>
<head>
    <meta charset="utf-8" />
    <title>Bill - #${escapeHtml(order.id)}</title>
    <style>
        * { box-sizing: border-box; font-family: Arial, Helvetica, sans-serif; }
        body { margin: 24px; color: #0f172a; font-size: 13px; }
        .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px; }
        .brand { font-size: 20px; font-weight: 800; letter-spacing: 0.5px; }
        .muted { color: #475569; font-size: 12px; margin-top: 2px; }
        .meta { text-align: right; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
        .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; }
        .box-title { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.8px; color: #475569; margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
        th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 6px; text-align: left; }
        th { font-size: 11px; text-transform: uppercase; color: #475569; border-bottom: 2px solid #cbd5e1; }
        .num { text-align: right; white-space: nowrap; }
        .unavailable td { color: #94a3b8; text-decoration: line-through; }
        .tag { display: inline-block; margin-left: 6px; font-size: 9px; font-weight: 700; padding: 1px 5px; border: 1px solid #e11d48; color: #e11d48; border-radius: 4px; text-decoration: none; }
        .summary { width: 280px; margin-left: auto; border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; }
        .summary-row { display: flex; justify-content: space-between; margin-bottom: 6px; font-size: 12px; }
        .summary-total { border-top: 2px solid #0f172a; padding-top: 8px; margin-top: 8px; font-size: 15px; font-weight: 800; display: flex; justify-content: space-between; }
        .footer { margin-top: 24px; text-align: center; font-size: 11px; color: #64748b; }
        @media print { body { margin: 8px; } }
    </style>
</head>
<body>
    <div class="header">
        <div>
            <div class="brand">MEATYNS</div>
            <div class="muted">Order Bill / Tax Invoice</div>
            ${order.storeAddress ? `<div class="muted">Store: ${escapeHtml(order.storeAddress)}</div>` : ''}
        </div>
        <div class="meta">
            <div><strong>Order #${escapeHtml(order.id)}</strong></div>
            <div class="muted">${escapeHtml(order.date || '')}${order.time ? ` • ${escapeHtml(order.time)}` : ''}</div>
            <div class="muted">Status: ${escapeHtml(String(order.status || '').toUpperCase())}</div>
        </div>
    </div>

    <div class="grid">
        <div class="box">
            <div class="box-title">Customer</div>
            <div><strong>${escapeHtml(order.customer?.name || 'Customer')}</strong></div>
            <div class="muted">${escapeHtml(order.customer?.phone || '')}</div>
            <div class="muted" style="margin-top:4px;">${escapeHtml(order.address || '')}</div>
        </div>
        <div class="box">
            <div class="box-title">Payment &amp; Delivery</div>
            <div><strong>Payment:</strong> ${escapeHtml(order.payment || '')}</div>
            <div class="muted" style="margin-top:4px;"><strong>Method:</strong> ${escapeHtml(order.deliveryMethod || 'NORMAL')}</div>
            ${order.gatewayPaymentId ? `<div class="muted" style="margin-top:4px;"><strong>Txn ID:</strong> ${escapeHtml(order.gatewayPaymentId)}</div>` : ''}
        </div>
    </div>

    <table>
        <thead>
            <tr>
                <th>Item</th>
                <th class="num">Qty</th>
                <th class="num">Price</th>
                <th class="num">Total</th>
            </tr>
        </thead>
        <tbody>
            ${itemsHtml}
        </tbody>
    </table>

    <div class="summary">
        <div class="summary-row">
            <span>Subtotal</span>
            <span>₹${Number(order.bill?.subtotal ?? 0).toFixed(2)}</span>
        </div>
        <div class="summary-row">
            <span>Delivery Fee</span>
            <span>₹${Number(order.bill?.deliveryFee ?? 0).toFixed(2)}</span>
        </div>
        ${extraHtml}
        <div class="summary-total">
            <span>Total</span>
            <span>₹${Number(order.total || 0).toFixed(2)}</span>
        </div>
    </div>

    <div class="footer">Thank you for ordering with Meatyns!</div>
    <script>
        window.onload = function () {
            setTimeout(function () {
                window.focus();
                window.print();
            }, 150);
        };
    </script>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    return true;
}

/**
 * Generates and downloads a crisp A4 PDF invoice for the given seller order.
 */
export function downloadSellerOrderInvoicePdf(order) {
    if (!order) return;
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    let y = 16;

    // Header
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(18);
    pdf.text('MEATYNS', 14, y);
    pdf.setFontSize(11);
    pdf.text(`Order #${order.id}`, pageWidth - 14, y, { align: 'right' });

    y += 6;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(80, 80, 80);
    pdf.text('Order Bill / Invoice', 14, y);
    const dateLine = `${order.date || ''}${order.time ? `  ${order.time}` : ''}`.trim();
    if (dateLine) pdf.text(dateLine, pageWidth - 14, y, { align: 'right' });

    y += 5;
    pdf.setDrawColor(20, 20, 20);
    pdf.setLineWidth(0.5);
    pdf.line(14, y, pageWidth - 14, y);
    y += 7;

    // Customer & Payment info
    pdf.setTextColor(15, 23, 42);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    pdf.text('Customer Details', 14, y);
    pdf.text('Order & Payment', pageWidth / 2 + 4, y);

    y += 5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text(String(order.customer?.name || 'Customer'), 14, y);
    pdf.text(`Payment: ${String(order.payment || '')}`, pageWidth / 2 + 4, y);

    y += 4.5;
    pdf.text(String(order.customer?.phone || ''), 14, y);
    pdf.text(`Status: ${String(order.status || '').toUpperCase()}`, pageWidth / 2 + 4, y);

    y += 4.5;
    const addressLines = pdf.splitTextToSize(String(order.address || ''), pageWidth / 2 - 22);
    pdf.text(addressLines, 14, y);
    pdf.text(`Delivery: ${String(order.deliveryMethod || 'NORMAL')}`, pageWidth / 2 + 4, y);
    y += Math.max(addressLines.length * 4.5, 6) + 5;

    // Items table header
    pdf.setFillColor(241, 245, 249);
    pdf.rect(14, y - 4, pageWidth - 28, 7, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text('Item', 16, y);
    pdf.text('Qty', 124, y, { align: 'right' });
    pdf.text('Price', 156, y, { align: 'right' });
    pdf.text('Total', pageWidth - 16, y, { align: 'right' });
    y += 6;

    pdf.setFont('helvetica', 'normal');
    for (const item of order.items || []) {
        if (y > 265) {
            pdf.addPage();
            y = 18;
        }
        const isUnavailable = item.status === 'UNAVAILABLE';
        const label = isUnavailable ? `${item.name} (OUT OF STOCK)` : String(item.name || '');
        const itemLines = pdf.splitTextToSize(label, 96);
        const lineTotal = isUnavailable ? 0 : Number(item.price || 0) * Number(item.qty || 0);

        pdf.text(itemLines, 16, y);
        pdf.text(String(Number(item.qty || 0)), 124, y, { align: 'right' });
        pdf.text(formatMoney(item.price), 156, y, { align: 'right' });
        pdf.text(formatMoney(lineTotal), pageWidth - 16, y, { align: 'right' });
        y += Math.max(itemLines.length * 4.5, 5.5);
    }

    y += 3;
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.3);
    pdf.line(14, y, pageWidth - 14, y);
    y += 6;

    // Summary
    const summaryXLabel = pageWidth - 76;
    const summaryXVal = pageWidth - 16;
    const writeSummaryRow = (label, value, bold = false) => {
        pdf.setFont('helvetica', bold ? 'bold' : 'normal');
        pdf.setFontSize(bold ? 11 : 9.5);
        pdf.text(label, summaryXLabel, y);
        pdf.text(value, summaryXVal, y, { align: 'right' });
        y += bold ? 6.5 : 5;
    };

    writeSummaryRow('Subtotal', formatMoney(order.bill?.subtotal ?? 0));
    writeSummaryRow('Delivery Fee', formatMoney(order.bill?.deliveryFee ?? 0));

    const extraRows = order.bill ? getOrderBillExtraRows(order.bill) : [];
    for (const row of extraRows) {
        writeSummaryRow(String(row.label), `${row.sign || ''}${formatMoney(row.amount)}`);
    }

    pdf.setDrawColor(15, 23, 42);
    pdf.line(summaryXLabel, y - 2, summaryXVal, y - 2);
    y += 2.5;
    writeSummaryRow('Total', formatMoney(order.total || 0), true);

    pdf.save(`Invoice_${order.id}.pdf`);
}
