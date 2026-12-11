import { env } from '../../config/env';
import { ALL_ROLES, ROLE_DEFAULT_PERMISSIONS } from '../../config/roles';
import { AddressLocation } from '../../models/AddressBD';
import { HomepageSection, SearchConfig, SiteConfig, FeatureFlag } from '../../models/Cms';
import { NotificationTemplate } from '../../models/Communication';
import { CourierConfig } from '../../models/Courier';
import { Warehouse } from '../../models/Inventory';
import { PaymentConfig } from '../../models/Payment';
import { Role } from '../../models/Role';
import { User } from '../../models/User';
import { generateRandomToken, hashPassword } from '../../utils/security';
import { isMongoConnected } from './mongo';

const BD_DIVISIONS_SEED: Array<{
  code: string;
  bn: string;
  en: string;
  districts: Array<{
    code: string;
    bn: string;
    en: string;
    zone: string;
    upazilas: Array<{
      code: string;
      bn: string;
      en: string;
      postOffice?: { code: string; bn: string; en: string; postalCode: string };
    }>;
  }>;
}> = [
  {
    code: 'DIV-DHK',
    bn: 'ঢাকা',
    en: 'Dhaka',
    districts: [
      {
        code: 'DIS-DHK',
        bn: 'ঢাকা',
        en: 'Dhaka',
        zone: 'inside_dhaka',
        upazilas: [
          { code: 'UPA-DHANMONDI', bn: 'ধানমন্ডি', en: 'Dhanmondi', postOffice: { code: 'PO-1205', bn: 'ধানমন্ডি', en: 'Dhanmondi', postalCode: '1205' } },
          { code: 'UPA-GULSHAN', bn: 'গুলশান', en: 'Gulshan', postOffice: { code: 'PO-1212', bn: 'গুলশান', en: 'Gulshan', postalCode: '1212' } },
          { code: 'UPA-MIRPUR', bn: 'মিরপুর', en: 'Mirpur', postOffice: { code: 'PO-1216', bn: 'মিরপুর', en: 'Mirpur', postalCode: '1216' } },
          { code: 'UPA-UTTARA', bn: 'উত্তরা', en: 'Uttara', postOffice: { code: 'PO-1230', bn: 'উত্তরা', en: 'Uttara', postalCode: '1230' } },
          { code: 'UPA-SAVAR', bn: 'সাভার', en: 'Savar', postOffice: { code: 'PO-1340', bn: 'সাভার', en: 'Savar', postalCode: '1340' } },
        ],
      },
      {
        code: 'DIS-GAZIPUR',
        bn: 'গাজীপুর',
        en: 'Gazipur',
        zone: 'sub_dhaka',
        upazilas: [
          { code: 'UPA-GAZIPUR-SADAR', bn: 'গাজীপুর সদর', en: 'Gazipur Sadar' },
          { code: 'UPA-TONGI', bn: 'টঙ্গী', en: 'Tongi' },
        ],
      },
      {
        code: 'DIS-NARAYANGANJ',
        bn: 'নারায়ণগঞ্জ',
        en: 'Narayanganj',
        zone: 'sub_dhaka',
        upazilas: [
          { code: 'UPA-NARAYANGANJ-SADAR', bn: 'নারায়ণগঞ্জ সদর', en: 'Narayanganj Sadar' },
          { code: 'UPA-FATULLAH', bn: 'ফতুল্লা', en: 'Fatullah' },
        ],
      },
    ],
  },
  {
    code: 'DIV-CTG',
    bn: 'চট্টগ্রাম',
    en: 'Chattogram',
    districts: [
      {
        code: 'DIS-CTG',
        bn: 'চট্টগ্রাম',
        en: 'Chattogram',
        zone: 'outside_dhaka',
        upazilas: [
          { code: 'UPA-PANCHLAISH', bn: 'পাঁচলাইশ', en: 'Panchlaish' },
          { code: 'UPA-KOTWALI-CTG', bn: 'কোতোয়ালী', en: 'Kotwali' },
          { code: 'UPA-HALISHAHAR', bn: 'হালিশহর', en: 'Halishahar' },
        ],
      },
      {
        code: 'DIS-COXSBAZAR',
        bn: 'কক্সবাজার',
        en: "Cox's Bazar",
        zone: 'outside_dhaka',
        upazilas: [{ code: 'UPA-COX-SADAR', bn: 'কক্সবাজার সদর', en: "Cox's Bazar Sadar" }],
      },
    ],
  },
  {
    code: 'DIV-RAJ',
    bn: 'রাজশাহী',
    en: 'Rajshahi',
    districts: [
      {
        code: 'DIS-RAJ',
        bn: 'রাজশাহী',
        en: 'Rajshahi',
        zone: 'outside_dhaka',
        upazilas: [
          { code: 'UPA-BOALIA', bn: 'বোয়ালিয়া', en: 'Boalia' },
          { code: 'UPA-MOTIHAR', bn: 'মতিহার', en: 'Motihar' },
        ],
      },
    ],
  },
  {
    code: 'DIV-KHL',
    bn: 'খুলনা',
    en: 'Khulna',
    districts: [
      {
        code: 'DIS-KHL',
        bn: 'খুলনা',
        en: 'Khulna',
        zone: 'outside_dhaka',
        upazilas: [
          { code: 'UPA-SONADANGA', bn: 'সোনাডাঙ্গা', en: 'Sonadanga' },
          { code: 'UPA-KHALISHPUR', bn: 'খালিশপুর', en: 'Khalishpur' },
        ],
      },
    ],
  },
  {
    code: 'DIV-BAR',
    bn: 'বরিশাল',
    en: 'Barishal',
    districts: [
      {
        code: 'DIS-BAR',
        bn: 'বরিশাল',
        en: 'Barishal',
        zone: 'outside_dhaka',
        upazilas: [{ code: 'UPA-BAR-SADAR', bn: 'বরিশাল সদর', en: 'Barishal Sadar' }],
      },
    ],
  },
  {
    code: 'DIV-SYL',
    bn: 'সিলেট',
    en: 'Sylhet',
    districts: [
      {
        code: 'DIS-SYL',
        bn: 'সিলেট',
        en: 'Sylhet',
        zone: 'outside_dhaka',
        upazilas: [
          { code: 'UPA-SYL-SADAR', bn: 'সিলেট সদর', en: 'Sylhet Sadar' },
          { code: 'UPA-BEANIBAZAR', bn: 'বিয়ানীবাজার', en: 'Beanibazar' },
        ],
      },
    ],
  },
  {
    code: 'DIV-RNG',
    bn: 'রংপুর',
    en: 'Rangpur',
    districts: [
      {
        code: 'DIS-RNG',
        bn: 'রংপুর',
        en: 'Rangpur',
        zone: 'outside_dhaka',
        upazilas: [{ code: 'UPA-RNG-SADAR', bn: 'রংপুর সদর', en: 'Rangpur Sadar' }],
      },
    ],
  },
  {
    code: 'DIV-MYM',
    bn: 'ময়মনসিংহ',
    en: 'Mymensingh',
    districts: [
      {
        code: 'DIS-MYM',
        bn: 'ময়মনসিংহ',
        en: 'Mymensingh',
        zone: 'outside_dhaka',
        upazilas: [{ code: 'UPA-MYM-SADAR', bn: 'ময়মনসিংহ সদর', en: 'Mymensingh Sadar' }],
      },
    ],
  },
];

async function bootstrapSuperAdmin() {
  const { name, email, mobile, password } = env.superAdmin;
  if (!email || !password) {
    console.warn(
      '[Bootstrap] SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD not set in .env; skipping Super Admin sync.'
    );
    return;
  }

  const normalizedEmail = email.toLowerCase().trim();
  const existing = await User.findOne({
    $or: [{ isProtectedSuperAdmin: true }, { email: normalizedEmail }],
  });

  if (!existing) {
    await User.create({
      name: name || 'Super Admin',
      email: normalizedEmail,
      mobile: mobile || undefined,
      passwordHash: hashPassword(password),
      authProvider: 'local',
      role: 'super_admin',
      permissions: ['*'],
      isProtectedSuperAdmin: true,
      isActive: true,
      isDeleted: false,
      preferredLanguage: env.defaultLanguage,
      referralCode: `SA-${generateRandomToken(3).toUpperCase()}`,
    });
    console.log('[Bootstrap] Super Admin created from .env configuration.');
  } else {
    // Sync Super Admin details ONLY from .env
    existing.name = name || existing.name;
    existing.email = normalizedEmail;
    if (mobile) existing.mobile = mobile;
    existing.passwordHash = hashPassword(password);
    existing.role = 'super_admin';
    existing.permissions = ['*'];
    existing.isProtectedSuperAdmin = true;
    existing.isActive = true;
    existing.isDeleted = false;
    await existing.save();
    console.log('[Bootstrap] Super Admin synchronized from .env configuration.');
  }
}

async function bootstrapRoles() {
  try {
    const indexes = await Role.collection.indexes();
    if (indexes.some((index) => index.name === 'id_1')) {
      await Role.collection.dropIndex('id_1');
      console.log('[Bootstrap] Removed legacy roles index id_1.');
    }

    const roleDocuments = await Role.collection
      .find({}, { projection: { _id: 1, id: 1, slug: 1, name: 1 } })
      .toArray();
    const usedSlugs = new Set<string>();

    for (const roleDocument of roleDocuments) {
      const role = roleDocument as {
        _id: unknown;
        id?: unknown;
        slug?: unknown;
        name?: { bn?: unknown; en?: unknown };
      };
      const currentSlug = typeof role.slug === 'string' ? role.slug.trim().toLowerCase() : '';
      const legacyValue =
        (typeof role.id === 'string' && role.id) ||
        role.name?.en ||
        role.name?.bn;
      const generatedSlug = String(legacyValue || `role_${String(role._id).slice(-8)}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

      let finalSlug = currentSlug
        ? currentSlug.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
        : generatedSlug || `role_${String(role._id).slice(-8)}`;

      if (!finalSlug || usedSlugs.has(finalSlug)) {
        const suffix = String(role._id).replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase();
        finalSlug = `${generatedSlug || 'role'}_${suffix || 'legacy'}`;
        let sequence = 2;
        while (usedSlugs.has(finalSlug)) {
          finalSlug = `${generatedSlug || 'role'}_${suffix || 'legacy'}_${sequence++}`;
        }
      }

      usedSlugs.add(finalSlug);
      if (role.slug !== finalSlug) {
        await Role.collection.updateOne({ _id: roleDocument._id }, { $set: { slug: finalSlug } });
      }
    }
  } catch (err) {
    const mongoError = err as { code?: number; codeName?: string };
    if (mongoError.code !== 26 && mongoError.codeName !== 'NamespaceNotFound') {
      throw err;
    }
  }

  await Role.syncIndexes();

  for (const roleSlug of ALL_ROLES) {
    const existing = await Role.findOne({ slug: roleSlug });
    if (!existing) {
      await Role.create({
        slug: roleSlug,
        name: { bn: roleSlug.replaceAll('_', ' '), en: roleSlug.replaceAll('_', ' ') },
        permissions: ROLE_DEFAULT_PERMISSIONS[roleSlug] || [],
        isSystem: true,
        isActive: true,
      });
    }
  }
}

async function bootstrapSiteConfig() {
  const exists = await SiteConfig.findOne({ key: 'default' });
  if (!exists) {
    await SiteConfig.create({
      key: 'default',
      branding: {
        websiteName: { bn: env.appName, en: env.appName },
      },
      businessRules: {
        defaultLanguage: env.defaultLanguage,
        currency: env.defaults.currency,
        vatPercent: env.defaults.vatPercent,
        insideDhakaCharge: env.defaults.insideDhakaCharge,
        outsideDhakaCharge: env.defaults.outsideDhakaCharge,
        activeStorageProvider: env.storage.provider,
        smsProvider: env.sms.provider,
        invoiceBusinessName: env.appName,
      },
      pixels: {
        metaPixelId: env.pixels.metaPixelId,
        tiktokPixelId: env.pixels.tiktokPixelId,
        ga4MeasurementId: env.pixels.ga4MeasurementId,
        gtmContainerId: env.pixels.gtmContainerId,
        serverSideTrackingEnabled: true,
      },
      rateLimits: {
        api: env.rateLimit.apiMax,
        login: env.rateLimit.authMax,
        adminLogin: env.rateLimit.adminAuthMax,
        search: env.rateLimit.searchMax,
        checkout: env.rateLimit.checkoutMax,
        orderSubmit: env.rateLimit.orderMax,
        coupon: env.rateLimit.couponMax,
        review: env.rateLimit.reviewMax,
        contact: env.rateLimit.contactMax,
      },
    });
  }
}

async function bootstrapCouriersAndPayments() {
  const couriers: Array<{ provider: 'pathao' | 'steadfast' | 'redx' | 'paperfly' | 'ecourier'; name: string }> = [
    { provider: 'steadfast', name: 'Steadfast Courier' },
    { provider: 'pathao', name: 'Pathao Courier' },
    { provider: 'redx', name: 'RedX' },
    { provider: 'paperfly', name: 'Paperfly' },
    { provider: 'ecourier', name: 'eCourier' },
  ];
  for (const c of couriers) {
    await CourierConfig.updateOne(
      { provider: c.provider },
      { $setOnInsert: { provider: c.provider, displayName: c.name, isEnabled: false, isDefault: c.provider === 'steadfast' } },
      { upsert: true }
    );
  }

  const payments: Array<{ provider: 'cod' | 'bkash' | 'nagad' | 'rocket' | 'sslcommerz' | 'aamarpay'; bn: string; en: string; enabled: boolean }> = [
    { provider: 'cod', bn: 'ক্যাশ অন ডেলিভারি', en: 'Cash on Delivery', enabled: true },
    { provider: 'bkash', bn: 'বিকাশ', en: 'bKash', enabled: false },
    { provider: 'nagad', bn: 'নগদ', en: 'Nagad', enabled: false },
    { provider: 'rocket', bn: 'রকেট', en: 'Rocket', enabled: false },
    { provider: 'sslcommerz', bn: 'এসএসএলকমার্জ', en: 'SSLCommerz', enabled: false },
    { provider: 'aamarpay', bn: 'আমারপে', en: 'aamarPay', enabled: false },
  ];
  for (const p of payments) {
    await PaymentConfig.updateOne(
      { provider: p.provider },
      { $setOnInsert: { provider: p.provider, displayName: { bn: p.bn, en: p.en }, isEnabled: p.enabled, mode: 'sandbox' } },
      { upsert: true }
    );
  }
}

async function bootstrapBangladeshAddresses() {
  const count = await AddressLocation.countDocuments();
  if (count > 0) return;

  for (const div of BD_DIVISIONS_SEED) {
    const divDoc = await AddressLocation.create({
      level: 'division',
      code: div.code,
      name: { bn: div.bn, en: div.en },
      parentId: null,
      isActive: true,
    });

    for (const dist of div.districts) {
      const distDoc = await AddressLocation.create({
        level: 'district',
        code: dist.code,
        name: { bn: dist.bn, en: dist.en },
        parentId: divDoc._id,
        deliveryZone: dist.zone,
        isActive: true,
      });

      for (const upa of dist.upazilas) {
        const upaDoc = await AddressLocation.create({
          level: 'upazila',
          code: upa.code,
          name: { bn: upa.bn, en: upa.en },
          parentId: distDoc._id,
          deliveryZone: dist.zone,
          isActive: true,
        });

        const unionDoc = await AddressLocation.create({
          level: 'union_ward',
          code: `UNI-${upa.code}`,
          name: { bn: `${upa.bn} ওয়ার্ড ১`, en: `${upa.en} Ward 1` },
          parentId: upaDoc._id,
          deliveryZone: dist.zone,
          isActive: true,
        });

        if (upa.postOffice) {
          const poDoc = await AddressLocation.create({
            level: 'post_office',
            code: upa.postOffice.code,
            name: { bn: upa.postOffice.bn, en: upa.postOffice.en },
            parentId: unionDoc._id,
            postalCode: upa.postOffice.postalCode,
            deliveryZone: dist.zone,
            isActive: true,
          });

          await AddressLocation.create({
            level: 'village_area',
            code: `AREA-${upa.postOffice.code}`,
            name: { bn: `${upa.bn} মূল এলাকা`, en: `${upa.en} Main Area` },
            parentId: poDoc._id,
            postalCode: upa.postOffice.postalCode,
            deliveryZone: dist.zone,
            isActive: true,
          });
        }
      }
    }
  }
  console.log('[Bootstrap] Seeded Bangladesh 6-level address hierarchy.');
}

async function bootstrapDefaults() {
  await Warehouse.updateOne(
    { code: 'MAIN-DHK' },
    {
      $setOnInsert: {
        name: 'Dhaka Central Warehouse',
        code: 'MAIN-DHK',
        address: 'Dhaka, Bangladesh',
        division: 'Dhaka',
        district: 'Dhaka',
        isDefault: true,
        isActive: true,
      },
    },
    { upsert: true }
  );

  await SearchConfig.updateOne(
    { key: 'default' },
    {
      $setOnInsert: {
        key: 'default',
        synonyms: [
          { keyword: 'cover', relatedKeywords: ['case', 'protector', 'accessories'] },
          { keyword: 'phone', relatedKeywords: ['smartphone', 'mobile', 'charger'] },
        ],
        popularSearches: ['Smartphone', 'Earbuds', 'Smart Watch', 'Power Bank'],
        recommendedQueries: ['Best Seller', 'Flash Sale', 'New Arrival'],
      },
    },
    { upsert: true }
  );

  const defaultFlags = [
    { key: 'guest_checkout', name: 'Guest Checkout', isEnabled: true },
    { key: 'manual_order_verification', name: 'Manual Call Verification (No OTP)', isEnabled: true },
    { key: 'multi_vendor_mode', name: 'Multi-Vendor Expansion Readiness', isEnabled: false },
    { key: 'multi_branch_mode', name: 'Multi-Branch Expansion Readiness', isEnabled: false },
    { key: 'loyalty_rewards', name: 'Loyalty & Referral Program', isEnabled: true },
  ];
  for (const flag of defaultFlags) {
    await FeatureFlag.updateOne({ key: flag.key }, { $setOnInsert: flag }, { upsert: true });
  }

  const events: Array<{
    eventKey: 'order_received' | 'order_confirmed' | 'order_shipped' | 'order_delivered' | 'order_cancelled' | 'payment_received' | 'refund_processed' | 'back_in_stock' | 'price_drop' | 'campaign_started' | 'special_offer' | 'abandoned_cart';
    bnTitle: string;
    enTitle: string;
    bnBody: string;
    enBody: string;
  }> = [
    { eventKey: 'order_received', bnTitle: 'অর্ডার গ্রহণ করা হয়েছে', enTitle: 'Order Received', bnBody: 'আপনার অর্ডার #{{orderNumber}} সফলভাবে গ্রহণ করা হয়েছে।', enBody: 'Your order #{{orderNumber}} has been received.' },
    { eventKey: 'order_confirmed', bnTitle: 'অর্ডার নিশ্চিত হয়েছে', enTitle: 'Order Confirmed', bnBody: 'আপনার অর্ডার #{{orderNumber}} নিশ্চিত করা হয়েছে।', enBody: 'Your order #{{orderNumber}} has been confirmed.' },
    { eventKey: 'order_shipped', bnTitle: 'অর্ডার শিপ করা হয়েছে', enTitle: 'Order Shipped', bnBody: 'আপনার অর্ডার #{{orderNumber}} কুরিয়ারে হস্তান্তর করা হয়েছে।', enBody: 'Your order #{{orderNumber}} has been shipped.' },
    { eventKey: 'order_delivered', bnTitle: 'অর্ডার ডেলিভারি সম্পন্ন', enTitle: 'Order Delivered', bnBody: 'আপনার অর্ডার #{{orderNumber}} ডেলিভারি সম্পন্ন হয়েছে।', enBody: 'Your order #{{orderNumber}} has been delivered.' },
    { eventKey: 'order_cancelled', bnTitle: 'অর্ডার বাতিল করা হয়েছে', enTitle: 'Order Cancelled', bnBody: 'আপনার অর্ডার #{{orderNumber}} বাতিল করা হয়েছে।', enBody: 'Your order #{{orderNumber}} has been cancelled.' },
    { eventKey: 'payment_received', bnTitle: 'পেমেন্ট সফল', enTitle: 'Payment Received', bnBody: 'আপনার পেমেন্ট ৳{{amount}} গ্রহণ করা হয়েছে।', enBody: 'Your payment of BDT {{amount}} was received.' },
    { eventKey: 'refund_processed', bnTitle: 'রিফান্ড সম্পন্ন', enTitle: 'Refund Processed', bnBody: 'আপনার রিফান্ড ৳{{amount}} প্রসেস করা হয়েছে।', enBody: 'Your refund of BDT {{amount}} has been processed.' },
    { eventKey: 'back_in_stock', bnTitle: 'পণ্য স্টকে ফিরে এসেছে!', enTitle: 'Back in Stock!', bnBody: '{{productName}} এখন স্টকে পাওয়া যাচ্ছে।', enBody: '{{productName}} is back in stock.' },
    { eventKey: 'price_drop', bnTitle: 'দাম কমেছে!', enTitle: 'Price Drop Alert!', bnBody: '{{productName}}-এর দাম কমেছে। এখনই দেখুন!', enBody: 'Price dropped for {{productName}}!' },
    { eventKey: 'campaign_started', bnTitle: 'নতুন ক্যাম্পেইন শুরু!', enTitle: 'Campaign Started!', bnBody: '{{campaignName}} এখন চলছে!', enBody: '{{campaignName}} is now live!' },
    { eventKey: 'special_offer', bnTitle: 'বিশেষ অফার', enTitle: 'Special Offer', bnBody: 'আপনার জন্য রয়েছে আকর্ষণীয় ছাড়!', enBody: 'Exclusive special offer waiting for you!' },
    { eventKey: 'abandoned_cart', bnTitle: 'আপনার কার্টে পণ্য অপেক্ষা করছে', enTitle: 'Items waiting in your cart', bnBody: 'আপনার পছন্দের পণ্যগুলো অর্ডার করতে ভুলবেন না!', enBody: 'Complete your checkout before items sell out!' },
  ];

  for (const ev of events) {
    await NotificationTemplate.updateOne(
      { eventKey: ev.eventKey },
      {
        $setOnInsert: {
          eventKey: ev.eventKey,
          title: { bn: ev.bnTitle, en: ev.enTitle },
          body: { bn: ev.bnBody, en: ev.enBody },
          isEnabled: true,
        },
      },
      { upsert: true }
    );
  }

  const sectionCount = await HomepageSection.countDocuments();
  if (sectionCount === 0) {
    await HomepageSection.insertMany([
      { sectionType: 'hero', title: { bn: 'হিরো ব্যানার', en: 'Hero Banner' }, displayOrder: 1, displayPosition: 'top', isEnabled: true },
      { sectionType: 'category_section', title: { bn: 'জনপ্রিয় ক্যাটাগরি', en: 'Top Categories' }, displayOrder: 2, displayPosition: 'top', isEnabled: true },
      { sectionType: 'flash_sale', title: { bn: 'ফ্ল্যাশ সেল', en: 'Flash Sale' }, displayOrder: 3, displayPosition: 'middle', isEnabled: true },
      { sectionType: 'featured_products', title: { bn: 'ফিচার্ড পণ্য', en: 'Featured Products' }, displayOrder: 4, displayPosition: 'middle', isEnabled: true },
      { sectionType: 'new_arrivals', title: { bn: 'নতুন পণ্য', en: 'New Arrivals' }, displayOrder: 5, displayPosition: 'middle', isEnabled: true },
      { sectionType: 'best_selling', title: { bn: 'সর্বাধিক বিক্রিত', en: 'Best Selling' }, displayOrder: 6, displayPosition: 'bottom', isEnabled: true },
    ]);
  }
}

export async function runSystemBootstrap(): Promise<void> {
  if (!isMongoConnected()) return;
  try {
    await bootstrapSuperAdmin();
    await bootstrapRoles();
    await bootstrapSiteConfig();
    await bootstrapCouriersAndPayments();
    await bootstrapBangladeshAddresses();
    await bootstrapDefaults();
  } catch (err) {
    console.error('[Bootstrap] Error during system initialization:', err);
  }
}
