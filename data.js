/* Dubai Pharmacy Sales Tracker — Single Source of Truth Catalog (CATALOG_VERSION 2)
 * Plain vanilla JS, compatible with iOS Safari 16+ and Chrome. No build step.
 * Prices are in AED. `price` is the original price.
 * `promoPrice` applies ONLY inside promoFrom..promoUntil and ONLY when promoOn !== false.
 */
(function (global) {
  'use strict';

  var CATALOG_VERSION = 2;
  var PROMO_FROM = '2026-12-01';
  var PROMO_UNTIL = '2026-12-31';

  var BRAND_PREFIXES = {
    PX: 'PAXAS',
    DM: 'DERMA',
    VW: 'VITA',
    RX: 'RESPIRX',
    NR: 'NEURO',
    GC: 'GASTRO',
    OF: 'ORTHO',
    OP: 'OPTIC',
    PD: 'PEDIA',
    CG: 'CARDIO'
  };

  var DEFAULT_STORES = [
    'DUBAI MALL',
    'RESIDENCE',
    'IBN'
  ];

  /* Exact 51-product catalog (CATALOG_VERSION 2). */
  var DEFAULT_CATALOG = [
    // PAXAS (10 items — eligible for PAXAS 35% promo shortcut)
    { id: 'px-01', brand: 'PX', name: 'Omega-3 1000mg 60 Caps', short: 'PX Omega-3 60s', full: 'PAXAS Omega-3 1000mg 60 Caps', price: 145, promoPrice: 94.25, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-02', brand: 'PX', name: 'Vitamin D3 5000IU 90 Softgels', short: 'PX Vit D3 5000', full: 'PAXAS Vitamin D3 5000IU 90 Softgels', price: 98, promoPrice: 63.70, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-03', brand: 'PX', name: 'Magnesium Glycinate 60 Tabs', short: 'PX Mg Glyc 60s', full: 'PAXAS Magnesium Glycinate 60 Tabs', price: 120, promoPrice: 78.00, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-04', brand: 'PX', name: 'Collagen Marine Plus 30 Sachets', short: 'PX Collagen 30s', full: 'PAXAS Collagen Marine Plus 30 Sachets', price: 240, promoPrice: 156.00, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-05', brand: 'PX', name: 'Hair Skin Nails Biotin 60 Caps', short: 'PX Biotin 60s', full: 'PAXAS Hair Skin Nails Biotin 60 Caps', price: 115, promoPrice: 74.75, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-06', brand: 'PX', name: 'Multivitamin Active Men 60 Tabs', short: 'PX Multi Men', full: 'PAXAS Multivitamin Active Men 60 Tabs', price: 130, promoPrice: 84.50, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-07', brand: 'PX', name: 'Multivitamin Women 60 Tabs', short: 'PX Multi Women', full: 'PAXAS Multivitamin Women 60 Tabs', price: 130, promoPrice: 84.50, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-08', brand: 'PX', name: 'Probiotic 20B CFU 30 Caps', short: 'PX Probiotic', full: 'PAXAS Probiotic 20B CFU 30 Caps', price: 155, promoPrice: 100.75, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-09', brand: 'PX', name: 'Zinc Picolinate 30mg 90 Caps', short: 'PX Zinc 30mg', full: 'PAXAS Zinc Picolinate 30mg 90 Caps', price: 78, promoPrice: 50.70, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },
    { id: 'px-10', brand: 'PX', name: 'CoQ10 Ubiquinol 100mg 30 Softgels', short: 'PX CoQ10 100', full: 'PAXAS CoQ10 Ubiquinol 100mg 30 Softgels', price: 185, promoPrice: 120.25, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: true, promoLabel: 'PAXAS 35% OFF', img: '' },

    // DERMA (6 items)
    { id: 'dm-01', brand: 'DM', name: 'SPF50+ Invisible Fluid 50ml', short: 'DM SPF50 Fluid', full: 'DERMA SPF50+ Invisible Fluid 50ml', price: 112, promoPrice: 89.00, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: false, promoLabel: '20% OFF', img: '' },
    { id: 'dm-02', brand: 'DM', name: 'Hyaluronic Acid B5 Serum 30ml', short: 'DM HA Serum', full: 'DERMA Hyaluronic Acid B5 Serum 30ml', price: 165, promoPrice: 132.00, promoFrom: PROMO_FROM, promoUntil: PROMO_UNTIL, promoOn: false, promoLabel: '20% OFF', img: '' },
    { id: 'dm-03', brand: 'DM', name: 'Niacinamide 10% Drops 30ml', short: 'DM Niacinamide', full: 'DERMA Niacinamide 10% Drops 30ml', price: 95, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'dm-04', brand: 'DM', name: 'Ceramide Barrier Cream 200ml', short: 'DM Ceramide Cr', full: 'DERMA Ceramide Barrier Cream 200ml', price: 88, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'dm-05', brand: 'DM', name: 'Salicylic Foaming Gel 200ml', short: 'DM SA Gel 200', full: 'DERMA Salicylic Foaming Gel 200ml', price: 76, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'dm-06', brand: 'DM', name: 'Panthenol Repair Balm 100ml', short: 'DM Panthenol', full: 'DERMA Panthenol Repair Balm 100ml', price: 69, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // VITA (6 items)
    { id: 'vw-01', brand: 'VW', name: 'Vitamin C 1000mg Eff 20 Tabs', short: 'VW Vit C Eff', full: 'VITA Vitamin C 1000mg Eff 20 Tabs', price: 42, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'vw-02', brand: 'VW', name: 'Iron Bisglycinate + Vit C 60 Caps', short: 'VW Iron 60s', full: 'VITA Iron Bisglycinate + Vit C 60 Caps', price: 89, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'vw-03', brand: 'VW', name: 'B-Complex High Potency 60 Tabs', short: 'VW B-Complex', full: 'VITA B-Complex High Potency 60 Tabs', price: 74, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'vw-04', brand: 'VW', name: 'Calcium + D3 + K2 60 Tabs', short: 'VW Ca+D3+K2', full: 'VITA Calcium + D3 + K2 60 Tabs', price: 94, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'vw-05', brand: 'VW', name: 'Electrolyte Hydration 20 Sachets', short: 'VW Electrolyte', full: 'VITA Electrolyte Hydration 20 Sachets', price: 58, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'vw-06', brand: 'VW', name: 'Folic Acid 800mcg 90 Tabs', short: 'VW Folic 800', full: 'VITA Folic Acid 800mcg 90 Tabs', price: 48, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // RESPIRX (5 items)
    { id: 'rx-01', brand: 'RX', name: 'Isotonic Saline Nasal Spray 100ml', short: 'RX Saline 100', full: 'RESPIRX Isotonic Saline Nasal Spray 100ml', price: 39, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'rx-02', brand: 'RX', name: 'Ivy Leaf Cough Syrup 120ml', short: 'RX Ivy Syrup', full: 'RESPIRX Ivy Leaf Cough Syrup 120ml', price: 46, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'rx-03', brand: 'RX', name: 'Honey Eucalyptus Lozenges 24s', short: 'RX Lozenges 24', full: 'RESPIRX Honey Eucalyptus Lozenges 24s', price: 28, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'rx-04', brand: 'RX', name: 'Hypertonic Decongestant 50ml', short: 'RX Decong 50', full: 'RESPIRX Hypertonic Decongestant 50ml', price: 52, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'rx-05', brand: 'RX', name: 'Propolis Throat Spray 30ml', short: 'RX Propolis', full: 'RESPIRX Propolis Throat Spray 30ml', price: 62, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // NEURO (5 items)
    { id: 'nr-01', brand: 'NR', name: 'Melatonin 5mg Fast Dissolve 60s', short: 'NR Melat 5mg', full: 'NEURO Melatonin 5mg Fast Dissolve 60s', price: 82, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'nr-02', brand: 'NR', name: 'Ashwagandha KSM-66 60 Caps', short: 'NR Ashwa 60s', full: 'NEURO Ashwagandha KSM-66 60 Caps', price: 118, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'nr-03', brand: 'NR', name: 'L-Theanine 200mg Calm 60 Caps', short: 'NR L-Theanine', full: 'NEURO L-Theanine 200mg Calm 60 Caps', price: 96, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'nr-04', brand: 'NR', name: 'Ginkgo Biloba 120mg 60 Tabs', short: 'NR Ginkgo 120', full: 'NEURO Ginkgo Biloba 120mg 60 Tabs', price: 85, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'nr-05', brand: 'NR', name: 'Magnesium L-Threonate 60 Caps', short: 'NR Mg Threon', full: 'NEURO Magnesium L-Threonate 60 Caps', price: 175, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // GASTRO (5 items)
    { id: 'gc-01', brand: 'GC', name: 'Digestive Enzymes Plus 60 Caps', short: 'GC Enzymes', full: 'GASTRO Digestive Enzymes Plus 60 Caps', price: 98, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'gc-02', brand: 'GC', name: 'Activated Charcoal 250mg 40 Caps', short: 'GC Charcoal', full: 'GASTRO Activated Charcoal 250mg 40 Caps', price: 36, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'gc-03', brand: 'GC', name: 'Ginger Anti-Nausea 30 Caps', short: 'GC Ginger 30s', full: 'GASTRO Ginger Anti-Nausea 30 Caps', price: 44, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'gc-04', brand: 'GC', name: 'Psyllium Husk Fiber 250g', short: 'GC Psyllium', full: 'GASTRO Psyllium Husk Fiber 250g', price: 64, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'gc-05', brand: 'GC', name: 'Mint Oil Enteric 30 Softgels', short: 'GC Mint Oil', full: 'GASTRO Mint Oil Enteric 30 Softgels', price: 59, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // ORTHO (4 items)
    { id: 'of-01', brand: 'OF', name: 'Glucosamine Chondroitin 90 Tabs', short: 'OF Glucosamine', full: 'ORTHO Glucosamine Chondroitin 90 Tabs', price: 148, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'of-02', brand: 'OF', name: 'Turmeric Curcumin + Bioperine 60s', short: 'OF Curcumin', full: 'ORTHO Turmeric Curcumin + Bioperine 60s', price: 112, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'of-03', brand: 'OF', name: 'Arnica Relief Cold Gel 100ml', short: 'OF Arnica Gel', full: 'ORTHO Arnica Relief Cold Gel 100ml', price: 54, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'of-04', brand: 'OF', name: 'Heat Relief Patch 6s', short: 'OF Heat Patch', full: 'ORTHO Heat Relief Patch 6s', price: 38, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // OPTIC (3 items)
    { id: 'op-01', brand: 'OP', name: 'Lutein + Zeaxanthin 60 Softgels', short: 'OP Lutein 60s', full: 'OPTIC Lutein + Zeaxanthin 60 Softgels', price: 124, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'op-02', brand: 'OP', name: 'Lubricating Eye Drops 10ml', short: 'OP Eye Drops', full: 'OPTIC Lubricating Eye Drops 10ml', price: 42, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'op-03', brand: 'OP', name: 'Sterile Lid Wipes 20s', short: 'OP Lid Wipes', full: 'OPTIC Sterile Lid Wipes 20s', price: 49, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // PEDIA (4 items)
    { id: 'pd-01', brand: 'PD', name: 'Kids Multivitamin Gummies 60s', short: 'PD Kids Multi', full: 'PEDIA Kids Multivitamin Gummies 60s', price: 79, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'pd-02', brand: 'PD', name: 'Kids Omega-3 Chewables 60s', short: 'PD Kids Omega', full: 'PEDIA Kids Omega-3 Chewables 60s', price: 88, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'pd-03', brand: 'PD', name: 'Baby Vitamin D3 Drops 15ml', short: 'PD Baby D3', full: 'PEDIA Baby Vitamin D3 Drops 15ml', price: 56, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'pd-04', brand: 'PD', name: 'Kids Immunity Elderberry 120ml', short: 'PD Elderberry', full: 'PEDIA Kids Immunity Elderberry 120ml', price: 68, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },

    // CARDIO (3 items)
    { id: 'cg-01', brand: 'CG', name: 'Plant Sterols 800mg 60 Tabs', short: 'CG Sterols', full: 'CARDIO Plant Sterols 800mg 60 Tabs', price: 138, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'cg-02', brand: 'CG', name: 'Garlic Odorless 1000mg 90 Caps', short: 'CG Garlic 90s', full: 'CARDIO Garlic Odorless 1000mg 90 Caps', price: 72, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' },
    { id: 'cg-03', brand: 'CG', name: 'Beetroot Nitric Oxide 60 Caps', short: 'CG Beetroot', full: 'CARDIO Beetroot Nitric Oxide 60 Caps', price: 109, promoPrice: 0, promoFrom: '', promoUntil: '', promoOn: false, promoLabel: '', img: '' }
  ];

  global.PHARM_DATA = {
    CATALOG_VERSION: CATALOG_VERSION,
    PROMO_FROM: PROMO_FROM,
    PROMO_UNTIL: PROMO_UNTIL,
    BRAND_PREFIXES: BRAND_PREFIXES,
    DEFAULT_STORES: DEFAULT_STORES,
    DEFAULT_CATALOG: DEFAULT_CATALOG
  };
})(window);
