import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { cacheGet, cacheInvalidatePrefix, cacheSet } from '../../infrastructure/redis/client';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { AddressLocation } from '../../models/AddressBD';

export const addressesRouter = Router();

// Public cascading dropdown endpoint:
// Division -> District -> Upazila/Thana -> Union/Ward -> Post Office -> Village/Area
addressesRouter.get(
  '/',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const level = req.query.level ? String(req.query.level) : 'division';
    const parentId = req.query.parentId ? String(req.query.parentId) : null;
    const cacheKey = `bd_addr:${level}:${parentId || 'root'}`;

    const cached = await cacheGet(cacheKey);
    if (cached) return res.json({ success: true, data: cached });

    const filter: Record<string, unknown> = { level, isActive: true };
    if (parentId) {
      filter.parentId = parentId;
    } else if (level === 'division') {
      filter.parentId = null;
    }

    const locations = await AddressLocation.find(filter).sort({ 'name.en': 1 }).lean();
    await cacheSet(cacheKey, locations, 600);
    res.json({ success: true, data: locations });
  })
);

addressesRouter.get(
  '/divisions',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const data = await AddressLocation.find({ level: 'division', isActive: true })
      .sort({ 'name.en': 1 })
      .lean();
    res.json({ success: true, data });
  })
);

addressesRouter.get(
  '/children/:parentId',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const data = await AddressLocation.find({ parentId: req.params.parentId, isActive: true })
      .sort({ 'name.en': 1 })
      .lean();
    res.json({ success: true, data });
  })
);

// Admin Address Database Management (Section 22)
const locationSchema = z.object({
  level: z.enum(['division', 'district', 'upazila', 'union_ward', 'post_office', 'village_area']),
  name: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
  code: z.string().min(2),
  parentId: z.string().nullable().optional(),
  postalCode: z.string().optional(),
  deliveryZone: z.string().optional(),
  isActive: z.boolean().optional(),
});

addressesRouter.post(
  '/admin',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ADDRESS_MANAGE),
  validateBody(locationSchema),
  asyncHandler(async (req, res) => {
    const loc = await AddressLocation.create(req.body);
    await cacheInvalidatePrefix('bd_addr:');
    res.status(201).json({ success: true, data: loc });
  })
);

addressesRouter.patch(
  '/admin/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ADDRESS_MANAGE),
  validateBody(locationSchema.partial()),
  asyncHandler(async (req, res) => {
    const updated = await AddressLocation.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'ADDRESS_LOCATION_NOT_FOUND');
    await cacheInvalidatePrefix('bd_addr:');
    res.json({ success: true, data: updated });
  })
);

addressesRouter.delete(
  '/admin/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ADDRESS_MANAGE),
  asyncHandler(async (req, res) => {
    await AddressLocation.deleteOne({ _id: req.params.id });
    await cacheInvalidatePrefix('bd_addr:');
    res.json({ success: true, message: 'Location deleted' });
  })
);
