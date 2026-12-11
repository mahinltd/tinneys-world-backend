import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import {
  PurchaseOrder,
  StockDamage,
  StockMovement,
  Supplier,
  Warehouse,
  WarehouseStock,
} from '../../models/Inventory';
import { Product } from '../../models/Product';
import { generateRandomToken } from '../../utils/security';
import { recordAuditLog } from '../shared/auditAndNotify';

export const inventoryRouter = Router();

// --- Warehouses (Section 30) ---
inventoryRouter.get(
  '/warehouses',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_READ),
  asyncHandler(async (_req, res) => {
    const warehouses = await Warehouse.find().sort({ isDefault: -1 }).lean();
    res.json({ success: true, data: warehouses });
  })
);

inventoryRouter.post(
  '/warehouses',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.WAREHOUSE_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      code: z.string().min(2),
      address: z.string().min(4),
      division: z.string(),
      district: z.string(),
      phone: z.string().optional(),
      isDefault: z.boolean().optional(),
      staffIds: z.array(z.string()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const wh = await Warehouse.create({ ...req.body, code: req.body.code.toUpperCase() });
    res.status(201).json({ success: true, data: wh });
  })
);

// --- Stock Adjustment & Valuation (Section 29) ---
inventoryRouter.post(
  '/adjust',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_ADJUST),
  validateBody(
    z.object({
      productId: z.string(),
      variationId: z.string().optional(),
      warehouseId: z.string().optional(),
      quantityDelta: z.number().int(),
      note: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const prod = await Product.findById(req.body.productId);
    if (!prod) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    const prevStock = prod.stock;
    const nextStock = Math.max(0, prevStock + req.body.quantityDelta);
    prod.stock = nextStock;
    await prod.save();

    if (req.body.warehouseId) {
      await WarehouseStock.findOneAndUpdate(
        { warehouseId: req.body.warehouseId, productId: prod._id, variationId: req.body.variationId },
        { $inc: { quantity: req.body.quantityDelta }, $setOnInsert: { sku: prod.sku } },
        { upsert: true }
      );
    }

    const movement = await StockMovement.create({
      productId: prod._id,
      variationId: req.body.variationId,
      sku: prod.sku,
      warehouseId: req.body.warehouseId,
      type: 'manual_adjustment',
      quantityDelta: req.body.quantityDelta,
      previousStock: prevStock,
      newStock: nextStock,
      note: req.body.note,
      actorId: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      action: 'inventory_adjusted',
      resource: 'inventory',
      resourceId: prod.sku,
      before: { stock: prevStock },
      after: { stock: nextStock },
    });

    res.json({ success: true, data: { productId: prod._id, stock: nextStock, movement } });
  })
);

// Inter-warehouse Stock Transfer
inventoryRouter.post(
  '/transfer',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.WAREHOUSE_MANAGE),
  validateBody(
    z.object({
      fromWarehouseId: z.string(),
      toWarehouseId: z.string(),
      productId: z.string(),
      quantity: z.number().int().min(1),
      note: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const prod = await Product.findById(req.body.productId).select('sku');
    if (!prod) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    const source = await WarehouseStock.findOneAndUpdate(
      {
        warehouseId: req.body.fromWarehouseId,
        productId: req.body.productId,
        quantity: { $gte: req.body.quantity },
      },
      { $inc: { quantity: -req.body.quantity } },
      { new: true }
    );
    if (!source) throw new AppError(409, 'OUT_OF_STOCK', 'INSUFFICIENT_WAREHOUSE_STOCK');

    await WarehouseStock.findOneAndUpdate(
      { warehouseId: req.body.toWarehouseId, productId: req.body.productId },
      { $inc: { quantity: req.body.quantity }, $setOnInsert: { sku: prod.sku } },
      { upsert: true }
    );

    await StockMovement.insertMany([
      {
        productId: prod._id,
        sku: prod.sku,
        warehouseId: req.body.fromWarehouseId,
        type: 'transfer_out',
        quantityDelta: -req.body.quantity,
        previousStock: source.quantity + req.body.quantity,
        newStock: source.quantity,
        note: req.body.note,
        actorId: req.auth!.userId,
      },
      {
        productId: prod._id,
        sku: prod.sku,
        warehouseId: req.body.toWarehouseId,
        type: 'transfer_in',
        quantityDelta: req.body.quantity,
        previousStock: 0,
        newStock: req.body.quantity,
        note: req.body.note,
        actorId: req.auth!.userId,
      },
    ]);

    res.json({ success: true, message: 'Warehouse stock transfer completed' });
  })
);

inventoryRouter.get(
  '/alerts',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_READ),
  asyncHandler(async (_req, res) => {
    const [lowStock, outOfStock, valuation] = await Promise.all([
      Product.find({
        stock: { $gt: 0 },
        $expr: { $lte: ['$stock', '$lowStockThreshold'] },
        isActive: true,
      })
        .select('name sku stock lowStockThreshold costPrice')
        .lean(),
      Product.find({ stock: { $lte: 0 }, isActive: true }).select('name sku stock').lean(),
      Product.aggregate([
        { $match: { isActive: true } },
        {
          $group: {
            _id: null,
            totalUnits: { $sum: '$stock' },
            totalCostValuation: { $sum: { $multiply: ['$stock', '$costPrice'] } },
            totalRetailValuation: { $sum: { $multiply: ['$stock', '$regularPrice'] } },
          },
        },
      ]),
    ]);

    res.json({
      success: true,
      data: {
        lowStock,
        outOfStock,
        valuation: valuation[0] || { totalUnits: 0, totalCostValuation: 0, totalRetailValuation: 0 },
      },
    });
  })
);

inventoryRouter.get(
  '/movements',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_READ),
  asyncHandler(async (_req, res) => {
    const movements = await StockMovement.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, data: movements });
  })
);

// --- Suppliers & Purchase Orders (Section 31) ---
inventoryRouter.get(
  '/suppliers',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPLIER_MANAGE),
  asyncHandler(async (_req, res) => {
    const suppliers = await Supplier.find().sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: suppliers });
  })
);

inventoryRouter.post(
  '/suppliers',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPLIER_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      companyName: z.string().optional(),
      phone: z.string().min(6),
      email: z.string().email().optional(),
      address: z.string().optional(),
      notes: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const supplier = await Supplier.create(req.body);
    res.status(201).json({ success: true, data: supplier });
  })
);

inventoryRouter.post(
  '/purchase-orders',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPLIER_MANAGE),
  validateBody(
    z.object({
      supplierId: z.string(),
      warehouseId: z.string(),
      items: z.array(
        z.object({
          productId: z.string(),
          sku: z.string(),
          quantityOrdered: z.number().int().min(1),
          unitPurchasePrice: z.number().min(0),
        })
      ),
      notes: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const totalAmount = req.body.items.reduce(
      (s: number, i: { quantityOrdered: number; unitPurchasePrice: number }) =>
        s + i.quantityOrdered * i.unitPurchasePrice,
      0
    );
    const po = await PurchaseOrder.create({
      poNumber: `PO-${generateRandomToken(3).toUpperCase()}`,
      supplierId: req.body.supplierId,
      warehouseId: req.body.warehouseId,
      items: req.body.items,
      totalAmount,
      status: 'ordered',
      createdBy: req.auth!.userId,
      notes: req.body.notes,
    });
    res.status(201).json({ success: true, data: po });
  })
);

inventoryRouter.post(
  '/purchase-orders/:id/receive',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPLIER_MANAGE),
  asyncHandler(async (req, res) => {
    const po = await PurchaseOrder.findById(req.params.id);
    if (!po) throw new AppError(404, 'NOT_FOUND', 'PURCHASE_ORDER_NOT_FOUND');
    if (po.status === 'received') {
      return res.json({ success: true, data: po });
    }

    for (const item of po.items) {
      const prod = await Product.findByIdAndUpdate(
        item.productId,
        { $inc: { stock: item.quantityOrdered }, $set: { costPrice: item.unitPurchasePrice } },
        { new: true }
      );
      item.quantityReceived = item.quantityOrdered;

      await WarehouseStock.findOneAndUpdate(
        { warehouseId: po.warehouseId, productId: item.productId },
        { $inc: { quantity: item.quantityOrdered }, $setOnInsert: { sku: item.sku } },
        { upsert: true }
      );

      if (prod) {
        await StockMovement.create({
          productId: prod._id,
          sku: item.sku,
          warehouseId: po.warehouseId,
          type: 'purchase_in',
          quantityDelta: item.quantityOrdered,
          previousStock: prod.stock - item.quantityOrdered,
          newStock: prod.stock,
          unitCost: item.unitPurchasePrice,
          referenceType: 'purchase_order',
          referenceId: po.poNumber,
          actorId: req.auth!.userId,
        });
      }
    }

    po.status = 'received';
    po.receivedAt = new Date();
    await po.save();

    await Supplier.updateOne(
      { _id: po.supplierId },
      { $inc: { totalPurchasedAmount: po.totalAmount, dueAmount: po.totalAmount } }
    );

    res.json({ success: true, data: po });
  })
);

// --- Stock Damage & Expiry Write-Offs (Section 115) ---
inventoryRouter.get(
  '/damages',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_READ),
  asyncHandler(async (_req, res) => {
    const damages = await StockDamage.find()
      .populate('productId', 'name sku')
      .populate('warehouseId', 'name code')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json({ success: true, data: damages });
  })
);

inventoryRouter.post(
  '/damages',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_ADJUST),
  validateBody(
    z.object({
      productId: z.string(),
      variationId: z.string().optional(),
      warehouseId: z.string().optional(),
      quantity: z.number().int().min(1),
      reason: z.enum(['damaged_in_transit', 'warehouse_damage', 'expired', 'defective', 'lost', 'other']),
      batchNumber: z.string().optional(),
      evidenceUrls: z.array(z.string().url()).optional(),
      note: z.string().max(500).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const prod = await Product.findById(req.body.productId);
    if (!prod) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    const prevStock = prod.stock;
    const nextStock = Math.max(0, prevStock - req.body.quantity);
    prod.stock = nextStock;
    await prod.save();

    if (req.body.warehouseId) {
      await WarehouseStock.updateOne(
        { warehouseId: req.body.warehouseId, productId: prod._id, variationId: req.body.variationId },
        { $inc: { quantity: -req.body.quantity } }
      );
    }

    const damage = await StockDamage.create({
      damageCode: `DMG-${generateRandomToken(3).toUpperCase()}`,
      warehouseId: req.body.warehouseId,
      productId: prod._id,
      variationId: req.body.variationId,
      sku: prod.sku,
      quantity: req.body.quantity,
      reason: req.body.reason,
      batchNumber: req.body.batchNumber,
      estimatedLoss: Math.round((prod.costPrice || 0) * req.body.quantity * 100) / 100,
      evidenceUrls: req.body.evidenceUrls || [],
      note: req.body.note,
      reportedBy: req.auth!.userId,
    });

    await StockMovement.create({
      productId: prod._id,
      variationId: req.body.variationId,
      sku: prod.sku,
      warehouseId: req.body.warehouseId,
      type: req.body.reason === 'expired' ? 'expiry_writeoff' : 'damage_writeoff',
      quantityDelta: -req.body.quantity,
      previousStock: prevStock,
      newStock: nextStock,
      unitCost: prod.costPrice,
      referenceType: 'stock_damage',
      referenceId: damage.damageCode,
      note: req.body.note,
      actorId: req.auth!.userId,
    });

    await recordAuditLog({
      req,
      action: 'stock_damage_recorded',
      resource: 'inventory',
      resourceId: damage.damageCode,
      after: { sku: prod.sku, quantity: req.body.quantity, reason: req.body.reason },
    });

    res.status(201).json({ success: true, data: damage });
  })
);

// --- Batch & Expiry Date Tracking (Section 116) ---
inventoryRouter.post(
  '/batches',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_ADJUST),
  validateBody(
    z.object({
      warehouseId: z.string(),
      productId: z.string(),
      variationId: z.string().optional(),
      batchNumber: z.string().min(2),
      quantity: z.number().int().min(1),
      manufacturedAt: z.string().optional(),
      expiryDate: z.string().optional(),
      unitCost: z.number().min(0).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const prod = await Product.findById(req.body.productId).select('sku');
    if (!prod) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    const ws = await WarehouseStock.findOneAndUpdate(
      {
        warehouseId: req.body.warehouseId,
        productId: prod._id,
        variationId: req.body.variationId,
      },
      {
        $inc: { quantity: req.body.quantity },
        $setOnInsert: { sku: prod.sku },
        $push: {
          batches: {
            batchNumber: req.body.batchNumber,
            quantity: req.body.quantity,
            manufacturedAt: req.body.manufacturedAt ? new Date(req.body.manufacturedAt) : undefined,
            expiryDate: req.body.expiryDate ? new Date(req.body.expiryDate) : undefined,
            unitCost: req.body.unitCost,
          },
        },
      },
      { new: true, upsert: true }
    );

    res.status(201).json({ success: true, data: ws });
  })
);

inventoryRouter.get(
  '/expiring',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.INVENTORY_READ),
  asyncHandler(async (req, res) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days || 30)));
    const cutoff = new Date(Date.now() + days * 86_400_000);

    const stocks = await WarehouseStock.find({
      'batches.expiryDate': { $lte: cutoff },
    })
      .populate('productId', 'name sku')
      .populate('warehouseId', 'name code')
      .lean();

    const now = Date.now();
    const expiringItems = stocks.flatMap((ws) =>
      (ws.batches || [])
        .filter((b) => b.expiryDate && new Date(b.expiryDate).getTime() <= cutoff.getTime() && b.quantity > 0)
        .map((b) => ({
          warehouse: ws.warehouseId,
          product: ws.productId,
          sku: ws.sku,
          batchNumber: b.batchNumber,
          quantity: b.quantity,
          expiryDate: b.expiryDate,
          isExpired: new Date(b.expiryDate!).getTime() <= now,
        }))
    );

    res.json({ success: true, data: expiringItems });
  })
);
