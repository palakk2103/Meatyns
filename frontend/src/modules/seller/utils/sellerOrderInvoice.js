import { jsPDF } from 'jspdf';
import { getOrderBill, getOrderBillExtraRows } from '@/shared/utils/orderBill';
import { getLegacyStatusFromOrder } from '@/shared/utils/orderStatus';
import { getPaymentInfo } from '@/shared/utils/paymentInfo';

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

function getItemVariantLabel(item) {
    if (item?.variantName) return String(item.variantName).trim();
    if (item?.unitValue && item?.unit) return `${item.unitValue} ${item.unit}`.trim();
    return item?.unit ? String(item.unit).trim() : '';
}

function getPaymentSummary(order) {
    const isPaid = Boolean(order?.paymentInfo?.isPaid);
    const isCod = Boolean(order?.paymentInfo?.isCod) || /cod|cash/i.test(String(order?.payment || ''));
    const statusBadge = isPaid ? 'PAID' : isCod ? 'COD' : 'PENDING';
    const paymentLine = isPaid
        ? `Paid via Online${order?.gatewayPaymentId ? ` (Txn: ${order.gatewayPaymentId})` : ''}`
        : isCod
        ? 'Cash on Delivery (Pay on Delivery)'
        : String(order?.payment || 'Payment Pending');
    return { statusBadge, paymentLine };
}

function getTotalPacketsQty(items = []) {
    return items.reduce((sum, item) => {
        if (item?.status === 'UNAVAILABLE') return sum;
        return sum + Number(item?.qty || 0);
    }, 0);
}

/**
 * Normalizes a raw API order (from sellerApi.getOrders / socket) into the shape
 * expected by printSellerOrderBill().
 */
export function formatSellerOrderForBill(order) {
    if (!order) return null;
    if (order.id && order.bill && order.paymentInfo && Array.isArray(order.items)) {
        return order;
    }

    const paymentInfo = getPaymentInfo(order);
    const stripLeadingCode = (str) => String(str || '').replace(/^[A-Z0-9]{4}\+[A-Z0-9]{2,3},?\s*/i, '').trim();

    return {
        id: order.orderId || order.id || '',
        _id: order._id,
        customer: {
            name: order.customer?.name || 'Customer',
            phone: order.customer?.phone || '',
        },
        items: (order.items || []).map((item, itemIdx) => ({
            itemIndex: itemIdx,
            name: item.name,
            variantName: item.variantName || '',
            unit: item.unit || '',
            unitValue: item.unitValue ?? null,
            price: item.price,
            qty: item.qty ?? item.quantity ?? 0,
            status: item.status || 'AVAILABLE',
        })),
        total: order.pricing?.total ?? order.total ?? 0,
        bill: order.bill || getOrderBill(order),
        status: order.status && !order.workflowStatus ? order.status : getLegacyStatusFromOrder(order),
        date: order.createdAt
            ? new Date(order.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
            : (order.date || ''),
        time: order.createdAt
            ? new Date(order.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
            : (order.time || ''),
        address: typeof order.address === 'string'
            ? order.address
            : order.address
                ? [stripLeadingCode(order.address.address), order.address.landmark ? `Landmark: ${order.address.landmark}` : '', order.address.city]
                    .filter(Boolean)
                    .join(', ')
                : '',
        storeName: order.seller?.shopName || order.storeName || '',
        storeAddress: order.storeAddress || [order.seller?.address, order.seller?.locality, order.seller?.city]
            .filter(Boolean)
            .filter((part, i, arr) => !arr.slice(0, i).some((q) => String(q).includes(part)))
            .join(', '),
        gstNumber: order.seller?.gstNumber || order.seller?.gst || order.gstNumber || '',
        fssaiNumber: order.seller?.fssaiNumber || order.seller?.fssai || order.fssaiNumber || '',
        paymentInfo,
        payment: `${paymentInfo.modeLabel} - ${paymentInfo.statusLabel}`,
        gatewayPaymentId: order.payment?.transactionId || order.gatewayPaymentId || '',
        deliveryMethod: order.deliveryMethod || 'NORMAL',
    };
}

function printViaHiddenIframe(html) {
    if (typeof document === 'undefined') return false;
    try {
        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed';
        iframe.style.left = '-9999px';
        iframe.style.top = '0';
        iframe.style.width = '420px';
        iframe.style.height = '600px';
        iframe.style.border = '0';
        iframe.style.pointerEvents = 'none';
        iframe.setAttribute('aria-hidden', 'true');
        document.body.appendChild(iframe);

        const win = iframe.contentWindow;
        const doc = win?.document;
        if (!win || !doc) {
            iframe.remove();
            return false;
        }

        let cleanedUp = false;
        const cleanup = () => {
            if (cleanedUp) return;
            cleanedUp = true;
            setTimeout(() => {
                if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
            }, 1000);
        };

        let printed = false;
        const triggerPrint = () => {
            if (printed) return;
            printed = true;
            try {
                win.focus();
                win.print();
            } catch {
                cleanup();
            }
        };

        iframe.addEventListener('load', triggerPrint, { once: true });

        doc.open();
        doc.write(html);
        doc.close();

        try {
            win.addEventListener('afterprint', cleanup, { once: true });
        } catch {
            /* ignore if cross-origin/restricted */
        }

        // Fallback if load already fired synchronously during doc.close()
        setTimeout(triggerPrint, 250);
        setTimeout(cleanup, 60000);
        return true;
    } catch {
        return false;
    }
}

/**
 * Prints a clean invoice via a hidden iframe (no pop-up blocker, works with A4 and 58mm/80mm thermal printers),
 * falling back to a pop-up window if iframe printing is unavailable.
 */
export function printSellerOrderBill(order) {
    if (!order) return false;

    const { statusBadge, paymentLine } = getPaymentSummary(order);
    const totalQty = getTotalPacketsQty(order.items);
    const extraRows = order.bill ? getOrderBillExtraRows(order.bill) : [];

    const itemsHtml = (order.items || [])
        .map((item) => {
            const isUnavailable = item.status === 'UNAVAILABLE';
            const lineTotal = isUnavailable ? 0 : Number(item.price || 0) * Number(item.qty || 0);
            const variantLabel = getItemVariantLabel(item);
            const variantLine = variantLabel
                ? `<div class="variant">(${escapeHtml(variantLabel)})</div>`
                : '';
            return `
                <tr class="${isUnavailable ? 'unavailable' : ''}">
                    <td>
                        <div class="item-name">
                            ${escapeHtml(item.name)}
                            ${isUnavailable ? '<span class="tag">OUT OF STOCK</span>' : ''}
                        </div>
                        ${variantLine}
                    </td>
                    <td class="num">${Number(item.qty || 0)}</td>
                    <td class="num">${Number(item.price || 0).toFixed(2)}</td>
                    <td class="num">${lineTotal.toFixed(2)}</td>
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
        @page { size: 80mm auto; margin: 2mm; }
        * { box-sizing: border-box; font-family: Arial, Helvetica, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        html, body { margin: 0; padding: 0; color: #000; background: #fff; font-size: 11.5px; line-height: 1.35; }
        body { margin: 12px auto; width: 72mm; max-width: 72mm; }
        .center { text-align: center; }
        .brand { font-size: 20px; font-weight: 900; letter-spacing: 0.5px; color: #000; }
        .status-badge { display: inline-block; margin-top: 4px; padding: 2px 8px; font-size: 10.5px; font-weight: 800; border: 1.5px solid #000; border-radius: 3px; letter-spacing: 0.8px; color: #000; }
        .store-name { font-size: 12.5px; font-weight: 800; margin-top: 5px; color: #000; }
        .muted { color: #000; font-size: 10.5px; margin-top: 2px; line-height: 1.3; overflow-wrap: anywhere; word-break: break-word; }
        .divider { border-top: 1.5px solid #000; margin: 8px 0; }
        .divider-dashed { border-top: 1px dashed #000; margin: 7px 0; }
        .meta-row { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 4px; font-size: 11px; margin-top: 3px; }
        table { width: 100%; border-collapse: collapse; margin: 6px 0; table-layout: fixed; }
        th, td { padding: 4px 2px; text-align: left; vertical-align: top; color: #000; }
        th { font-size: 10px; text-transform: uppercase; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; }
        th.col-item { width: 44%; }
        th.col-qty { width: 13%; }
        th.col-price { width: 20%; }
        th.col-amt { width: 23%; }
        .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
        .item-name { font-weight: 700; font-size: 11px; overflow-wrap: anywhere; word-break: break-word; }
        .variant { font-size: 10px; color: #000; margin-top: 1px; font-weight: 600; }
        .unavailable td { color: #555; text-decoration: line-through; }
        .tag { display: inline-block; margin-left: 3px; font-size: 8.5px; font-weight: 700; padding: 1px 3px; border: 1px solid #000; color: #000; border-radius: 2px; text-decoration: none; }
        .tot-qty-row { display: flex; justify-content: space-between; font-weight: 700; font-size: 11.5px; padding: 5px 0; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; }
        .summary { margin-top: 6px; }
        .summary-row { display: flex; justify-content: space-between; margin-bottom: 3px; font-size: 11px; }
        .summary-total { border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 6px 0; margin: 5px 0; font-size: 13.5px; font-weight: 900; display: flex; justify-content: space-between; }
        .paid-line { font-size: 11px; font-weight: 700; margin-top: 4px; overflow-wrap: anywhere; }
        .footer { margin-top: 10px; text-align: center; font-size: 10.5px; color: #000; }
        @media print {
            html, body { width: 72mm; max-width: 72mm; margin: 0 auto; padding: 0; }
        }
    </style>
</head>
<body>
    <div class="center">
        <div class="brand">MEATYNS</div>
        <div class="status-badge">${escapeHtml(statusBadge)}</div>
        ${order.storeName ? `<div class="store-name">${escapeHtml(order.storeName)}</div>` : ''}
        ${order.storeAddress ? `<div class="muted">${escapeHtml(order.storeAddress)}</div>` : ''}
        ${order.gstNumber ? `<div class="muted">GST No: ${escapeHtml(order.gstNumber)}</div>` : ''}
    </div>

    <div class="divider"></div>

    <div>
        <div class="meta-row">
            <span><strong>Order #${escapeHtml(order.id)}</strong></span>
            <span><strong>${escapeHtml(order.deliveryMethod || 'NORMAL')}</strong></span>
        </div>
        <div class="muted"><strong>Name:</strong> ${escapeHtml(order.customer?.name || 'Customer')}${order.customer?.phone ? ` (${escapeHtml(order.customer.phone)})` : ''}</div>
        ${order.address ? `<div class="muted"><strong>Address:</strong> ${escapeHtml(order.address)}</div>` : ''}
        <div class="meta-row muted">
            <span>Date: ${escapeHtml(order.date || '')}${order.time ? ` • ${escapeHtml(order.time)}` : ''}</span>
            <span>Status: ${escapeHtml(String(order.status || '').toUpperCase())}</span>
        </div>
    </div>

    <table>
        <thead>
            <tr>
                <th class="col-item">Item</th>
                <th class="col-qty num">Qty.</th>
                <th class="col-price num">Price</th>
                <th class="col-amt num">Amount</th>
            </tr>
        </thead>
        <tbody>
            ${itemsHtml}
        </tbody>
    </table>

    <div class="tot-qty-row">
        <span>Total Qty: ${totalQty}</span>
        <span>Sub Total &nbsp; ₹${Number(order.bill?.subtotal ?? 0).toFixed(2)}</span>
    </div>

    <div class="summary">
        <div class="summary-row">
            <span>Delivery Fee</span>
            <span>₹${Number(order.bill?.deliveryFee ?? 0).toFixed(2)}</span>
        </div>
        ${extraHtml}
        <div class="summary-total">
            <span>Grand Total</span>
            <span>₹${Number(order.total || 0).toFixed(2)}</span>
        </div>
        <div class="paid-line">${escapeHtml(paymentLine)}</div>
    </div>

    <div class="divider-dashed"></div>
    <div class="footer">
        ${order.fssaiNumber ? `<div>FSSAI No: ${escapeHtml(order.fssaiNumber)}</div>` : ''}
        <div style="margin-top:4px;font-weight:700;">Thank You &amp; Visit Again..!</div>
    </div>
</body>
</html>`;

    if (printViaHiddenIframe(html)) {
        return true;
    }

    const popupScript = `<script>
        (function () {
            var printed = false;
            function triggerPrint() {
                if (printed) return;
                printed = true;
                window.focus();
                window.print();
            }
            window.onafterprint = function () {
                setTimeout(function () { window.close(); }, 300);
            };
            if (document.readyState === 'complete') {
                setTimeout(triggerPrint, 150);
            } else {
                window.addEventListener('load', function () { setTimeout(triggerPrint, 150); }, { once: true });
                setTimeout(triggerPrint, 500);
            }
        })();
    </script>`;

    const popupHtml = html.replace('</body>', `${popupScript}\n</body>`);
    const printWin = window.open('', '_blank', 'width=800,height=900');
    if (!printWin) return false;
    printWin.document.open();
    printWin.document.write(popupHtml);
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
    const { statusBadge, paymentLine } = getPaymentSummary(order);
    const totalQty = getTotalPacketsQty(order.items);
    let y = 16;

    // Header
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(18);
    pdf.text('MEATYNS', 14, y);
    pdf.setFontSize(11);
    pdf.text(`Order #${order.id} [${statusBadge}]`, pageWidth - 14, y, { align: 'right' });

    y += 5.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(60, 60, 60);
    if (order.storeName) {
        pdf.setFont('helvetica', 'bold');
        pdf.text(String(order.storeName), 14, y);
        pdf.setFont('helvetica', 'normal');
        y += 4.5;
    }
    if (order.storeAddress) {
        const storeLines = pdf.splitTextToSize(String(order.storeAddress), pageWidth / 2);
        pdf.text(storeLines, 14, y);
        y += storeLines.length * 4;
    }
    if (order.gstNumber) {
        pdf.text(`GST No: ${order.gstNumber}`, 14, y);
        y += 4;
    }
    const dateLine = `${order.date || ''}${order.time ? `  ${order.time}` : ''}`.trim();
    if (dateLine) pdf.text(dateLine, pageWidth - 14, 21.5, { align: 'right' });

    y = Math.max(y + 2, 28);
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
    pdf.text(`Name: ${String(order.customer?.name || 'Customer')}`, 14, y);
    pdf.text(`Payment: ${statusBadge}`, pageWidth / 2 + 4, y);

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
    pdf.text('Qty.', 124, y, { align: 'right' });
    pdf.text('Price', 156, y, { align: 'right' });
    pdf.text('Amount', pageWidth - 16, y, { align: 'right' });
    y += 6;

    pdf.setFont('helvetica', 'normal');
    for (const item of order.items || []) {
        if (y > 265) {
            pdf.addPage();
            y = 18;
        }
        const isUnavailable = item.status === 'UNAVAILABLE';
        const variantLabel = getItemVariantLabel(item);
        const baseName = isUnavailable ? `${item.name} (OUT OF STOCK)` : String(item.name || '');
        const label = variantLabel ? `${baseName}\n(${variantLabel})` : baseName;
        const itemLines = pdf.splitTextToSize(label, 96);
        const lineTotal = isUnavailable ? 0 : Number(item.price || 0) * Number(item.qty || 0);

        pdf.text(itemLines, 16, y);
        pdf.text(String(Number(item.qty || 0)), 124, y, { align: 'right' });
        pdf.text(formatMoney(item.price), 156, y, { align: 'right' });
        pdf.text(formatMoney(lineTotal), pageWidth - 16, y, { align: 'right' });
        y += Math.max(itemLines.length * 4.5, 5.5) + 1;
    }

    y += 2;
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.3);
    pdf.line(14, y, pageWidth - 14, y);
    y += 5.5;

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9.5);
    pdf.text(`Total Qty: ${totalQty}`, 16, y);
    y += 1;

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

    writeSummaryRow('Sub Total', formatMoney(order.bill?.subtotal ?? 0));
    writeSummaryRow('Delivery Fee', formatMoney(order.bill?.deliveryFee ?? 0));

    if (order.bill) {
        for (const row of getOrderBillExtraRows(order.bill)) {
            writeSummaryRow(row.label, `${row.sign}${formatMoney(row.amount)}`);
        }
    }

    pdf.setDrawColor(15, 23, 42);
    pdf.line(summaryXLabel, y - 2, summaryXVal, y - 2);
    y += 2;
    writeSummaryRow('Grand Total', formatMoney(order.total || 0), true);

    y += 2;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text(paymentLine, 14, y);

    if (order.fssaiNumber) {
        y += 6;
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8.5);
        pdf.text(`FSSAI No: ${order.fssaiNumber}`, 14, y);
    }

    y += 10;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(100, 116, 139);
    pdf.text('Thank You & Visit Again..!', pageWidth / 2, y, { align: 'center' });

    pdf.save(`Invoice_${order.id}.pdf`);
}
