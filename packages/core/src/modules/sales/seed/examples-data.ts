import type { EntityManager } from '@mikro-orm/postgresql'
import { SalesPaymentMethod, SalesShippingMethod } from '../data/entities'

export type SeedScope = { tenantId: string; organizationId: string }

export type ExampleShippingSeed = {
  code: string
  name: string
  description?: string
  carrierCode?: string
  providerKey?: string
  providerSettings?: Record<string, unknown>
  serviceLevel?: string
  estimatedTransitDays?: number
  baseRateNet: string
  baseRateGross?: string
  currencyCode?: string
}

export const EXAMPLE_SHIPPING_METHODS: ExampleShippingSeed[] = [
  {
    code: 'standard-ground',
    name: 'Normál futárszolgálat',
    description: 'Kézbesítés 3-5 munkanapon belül.',
    carrierCode: 'ground',
    providerKey: 'flat-rate',
    serviceLevel: 'ground',
    estimatedTransitDays: 5,
    baseRateNet: '9.90',
    baseRateGross: '9.90',
    currencyCode: 'USD',
    providerSettings: {
      applyBaseRate: false,
      rates: [
        {
          id: 'ground-small',
          name: 'Belföldi (0-5 kg)',
          metric: 'weight',
          min: 0,
          max: 5,
          amountNet: 9.9,
          amountGross: 9.9,
          currencyCode: 'USD',
        },
        {
          id: 'ground-heavy',
          name: 'Nehéz csomagok (5-20 kg)',
          metric: 'weight',
          min: 5,
          max: 20,
          amountNet: 14.9,
          amountGross: 14.9,
          currencyCode: 'USD',
        },
      ],
    },
  },
  {
    code: 'express-air',
    name: 'Expressz légi szállítás',
    description: 'Elsőbbségi futár (1-2 munkanap).',
    carrierCode: 'air',
    providerKey: 'flat-rate',
    serviceLevel: 'express',
    estimatedTransitDays: 2,
    baseRateNet: '19.90',
    baseRateGross: '19.90',
    currencyCode: 'USD',
    providerSettings: {
      applyBaseRate: false,
      rates: [
        {
          id: 'express-light',
          name: 'Expressz 0-2 kg',
          metric: 'weight',
          min: 0,
          max: 2,
          amountNet: 24.9,
          amountGross: 24.9,
          currencyCode: 'USD',
        },
        {
          id: 'express-standard',
          name: 'Expressz 2-10 kg',
          metric: 'weight',
          min: 2,
          max: 10,
          amountNet: 39.9,
          amountGross: 39.9,
          currencyCode: 'USD',
        },
      ],
    },
  },
] as const

export type ExamplePaymentSeed = {
  code: string
  name: string
  description?: string
  providerKey?: string
  providerSettings?: Record<string, unknown>
  terms?: string
}

export const EXAMPLE_PAYMENT_METHODS: ExamplePaymentSeed[] = [
  {
    code: 'card',
    name: 'Bankkártya',
    description: 'Visa, Mastercard, Amex.',
    providerKey: 'stripe',
    terms: 'A terhelés a feladáskor történik.',
    providerSettings: {
      publishableKey: 'pk_test_example',
      secretKey: 'sk_test_example',
      applicationFeePercent: 2.9,
      applicationFeeFlat: 0.3,
      captureMethod: 'automatic',
    },
  },
  {
    code: 'bank-transfer',
    name: 'Banki átutalás',
    description: 'Fizetés banki átutalással.',
    providerKey: 'wire-transfer',
    terms: 'Fizetési határidő: a számla kiállításától számított 7 nap.',
    providerSettings: {
      instructions: 'Kérjük, az összeget utalja a Példa Kereskedelmi Kft. részére, IBAN: HU00 0000 0000 0000 0000 0000 0000.',
      accountNumber: 'ACME-IBAN-0001',
      dueDays: 7,
    },
  },
  {
    code: 'cod',
    name: 'Utánvét',
    description: 'Fizetés a futárnak átvételkor.',
    providerKey: 'cash-on-delivery',
    providerSettings: {
      feeFlat: 4,
      feePercent: 1.5,
      maxOrderTotal: 500,
    },
  },
] as const

type EnsureOptions = { skipFlush?: boolean }

export async function ensureExampleShippingMethods(
  em: EntityManager,
  scope: SeedScope,
  options?: EnsureOptions
): Promise<Map<string, SalesShippingMethod>> {
  const existing = await em.find(SalesShippingMethod, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    deletedAt: null,
  })
  const map = new Map<string, SalesShippingMethod>()
  existing.forEach((entry) => map.set((entry.code ?? '').toLowerCase(), entry))
  const now = new Date()
  for (const seed of EXAMPLE_SHIPPING_METHODS) {
    const code = seed.code.toLowerCase()
    if (map.has(code)) continue
    const record = em.create(SalesShippingMethod, {
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      name: seed.name,
      code: seed.code,
      description: seed.description,
      carrierCode: seed.carrierCode,
      providerKey: seed.providerKey ?? null,
      serviceLevel: seed.serviceLevel,
      estimatedTransitDays: seed.estimatedTransitDays,
      baseRateNet: seed.baseRateNet,
      baseRateGross: seed.baseRateGross ?? seed.baseRateNet,
      currencyCode: seed.currencyCode ?? 'USD',
      isActive: true,
      metadata:
        seed.providerSettings && Object.keys(seed.providerSettings).length
          ? { providerSettings: seed.providerSettings }
          : null,
      createdAt: now,
      updatedAt: now,
    })
    em.persist(record)
    map.set(code, record)
  }
  if (!options?.skipFlush) {
    await em.flush()
  }
  return map
}

export async function ensureExamplePaymentMethods(
  em: EntityManager,
  scope: SeedScope,
  options?: EnsureOptions
): Promise<Map<string, SalesPaymentMethod>> {
  const existing = await em.find(SalesPaymentMethod, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    deletedAt: null,
  })
  const map = new Map<string, SalesPaymentMethod>()
  existing.forEach((entry) => map.set((entry.code ?? '').toLowerCase(), entry))
  const now = new Date()
  for (const seed of EXAMPLE_PAYMENT_METHODS) {
    const code = seed.code.toLowerCase()
    if (map.has(code)) continue
    const record = em.create(SalesPaymentMethod, {
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      name: seed.name,
      code: seed.code,
      description: seed.description ?? null,
      providerKey: seed.providerKey ?? null,
      terms: seed.terms ?? null,
      isActive: true,
      metadata:
        seed.providerSettings && Object.keys(seed.providerSettings).length
          ? { providerSettings: seed.providerSettings }
          : null,
      createdAt: now,
      updatedAt: now,
    })
    em.persist(record)
    map.set(code, record)
  }
  if (!options?.skipFlush) {
    await em.flush()
  }
  return map
}
