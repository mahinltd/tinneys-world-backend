import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { env } from '../../config/env';
import type { IOrder } from '../../models/Order';
import type { ISiteConfig } from '../../models/Cms';

export type InvoiceType =
  | 'customer'
  | 'courier_packing_slip'
  | 'owner'
  | 'admin'
  | 'order_summary';

export async function generateOrderInvoicePdf(
  order: IOrder,
  invoiceType: InvoiceType,
  siteConfig?: ISiteConfig | null
): Promise<Buffer> {
  const businessName = siteConfig?.businessRules?.invoiceBusinessName || env.appName;
  const businessAddress = siteConfig?.businessRules?.invoiceAddress || 'Dhaka, Bangladesh';
  const businessPhone = siteConfig?.businessRules?.invoicePhone || siteConfig?.footer?.contactPhone || '';
  const businessEmail = siteConfig?.businessRules?.invoiceEmail || siteConfig?.footer?.contactEmail || '';

  const trackingUrl = `${env.frontendUrl}/track/${order.orderNumber}`;
  const qrDataUrl = await QRCode.toDataURL(trackingUrl, { width: 96, margin: 1 });
  const qrBuffer = Buffer.from(qrDataUrl.split(',')[1], 'base64');

  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const titleMap: Record<InvoiceType, string> = {
    customer: 'CUSTOMER INVOICE',
    courier_packing_slip: 'COURIER PACKING SLIP',
    owner: 'OWNER INVOICE (PROFIT & COST)',
    admin: 'ADMIN INVOICE',
    order_summary: 'ORDER SUMMARY',
  };

  // Header
  doc.fontSize(18).text(businessName, 40, 40);
  doc.fontSize(9).text(businessAddress, 40, 62);
  if (businessPhone || businessEmail) {
    doc.text(`${businessPhone}  ${businessEmail}`, 40, 74);
  }

  doc.fontSize(13).text(titleMap[invoiceType], 350, 40, { align: 'right' });
  doc.fontSize(9).text(`Invoice #: ${order.invoiceNumber}`, 350, 58, { align: 'right' });
  doc.text(`Order #: ${order.orderNumber}`, 350, 70, { align: 'right' });
  doc.text(`Date: ${new Date(order.createdAt).toISOString().slice(0, 10)}`, 350, 82, { align: 'right' });
  doc.image(qrBuffer, 480, 96, { width: 72 });

  doc.moveDown(2);
  doc.fontSize(10).text('Customer & Delivery Details:', 40, 115, { underline: true });
  doc.fontSize(9).text(`Name: ${order.customer.name}`, 40, 132);
  doc.text(`Mobile: ${order.customer.mobile}`, 40, 145);
  doc.text(
    `Address: ${order.shippingAddress.fullAddress}, ${order.shippingAddress.upazila}, ${order.shippingAddress.district}, ${order.shippingAddress.division}`,
    40,
    158,
    { width: 410 }
  );

  if (order.courier?.trackingNumber) {
    doc.text(
      `Courier: ${order.courier.provider || ''} | Tracking: ${order.courier.trackingNumber}`,
      40,
      185
    );
  }

  // Table header
  let y = 215;
  doc.fontSize(9).text('Item (SKU)', 40, y);
  doc.text('Qty', 310, y, { width: 40, align: 'right' });
  if (invoiceType !== 'courier_packing_slip') {
    doc.text('Unit Price', 360, y, { width: 75, align: 'right' });
    doc.text('Total', 450, y, { width: 100, align: 'right' });
  }
  doc.moveTo(40, y + 14).lineTo(555, y + 14).stroke();
  y += 22;

  for (const item of order.items) {
    const label = `${item.name?.en || item.name?.bn || item.sku} (${item.sku})`;
    doc.fontSize(9).text(label, 40, y, { width: 260 });
    doc.text(String(item.quantity), 310, y, { width: 40, align: 'right' });
    if (invoiceType !== 'courier_packing_slip') {
      const effectiveUnit = item.discountPrice ?? item.unitPrice;
      doc.text(`${effectiveUnit.toFixed(2)}`, 360, y, { width: 75, align: 'right' });
      doc.text(`${item.lineTotal.toFixed(2)}`, 450, y, { width: 100, align: 'right' });
    }
    y += 20;
    if (y > 720) {
      doc.addPage();
      y = 40;
    }
  }

  doc.moveTo(40, y + 4).lineTo(555, y + 4).stroke();
  y += 16;

  if (invoiceType === 'courier_packing_slip') {
    const codDue =
      order.payment.method === 'cod'
        ? order.pricing.totalAmount - order.payment.paidAmount
        : 0;
    doc.fontSize(12).text(`COD AMOUNT TO COLLECT: ${order.pricing.currency} ${codDue.toFixed(2)}`, 40, y);
  } else {
    doc.fontSize(9);
    doc.text(`Subtotal: ${order.pricing.subtotal.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    y += 14;
    const totalDisc =
      order.pricing.itemDiscount + order.pricing.offerDiscount + order.pricing.couponDiscount;
    doc.text(`Discount: -${totalDisc.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    y += 14;
    doc.text(`VAT/Tax: ${order.pricing.taxAmount.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    y += 14;
    doc.text(`Delivery Charge: ${order.pricing.deliveryCharge.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    if ((order.pricing.loyaltyDiscount || 0) > 0) {
      y += 14;
      doc.text(`Loyalty Redeemed: -${order.pricing.loyaltyDiscount.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    }
    if ((order.pricing.giftCardDiscount || 0) > 0) {
      y += 14;
      doc.text(`Gift Card Credit: -${order.pricing.giftCardDiscount.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    }
    y += 16;
    doc.fontSize(11).text(`TOTAL: ${order.pricing.totalAmount.toFixed(2)} ${order.pricing.currency}`, 350, y, { align: 'right' });
    y += 16;
    doc.fontSize(9).text(`Payment: ${order.payment.method.toUpperCase()} (${order.payment.status.toUpperCase()})`, 350, y, { align: 'right' });

    if (invoiceType === 'owner' || invoiceType === 'admin') {
      const totalCost = order.items.reduce((sum, i) => sum + (i.costPrice || 0) * i.quantity, 0);
      const grossProfit = order.pricing.totalAmount - order.pricing.deliveryCharge - order.pricing.taxAmount - totalCost;
      y += 22;
      doc.text(`Internal Product Cost: ${totalCost.toFixed(2)} | Est. Gross Profit: ${grossProfit.toFixed(2)}`, 40, y);
      doc.text(`Risk Score: ${order.riskAssessment?.score ?? 0} (${order.riskAssessment?.level ?? 'low'})`, 40, y + 14);
    }
  }

  doc.end();

  return await new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}
