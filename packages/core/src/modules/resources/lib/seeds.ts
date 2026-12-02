import type { EntityManager } from '@mikro-orm/postgresql'
import { Dictionary, DictionaryEntry, type DictionaryManagerVisibility } from '@open-mercato/core/modules/dictionaries/data/entities'
import { normalizeDictionaryValue, sanitizeDictionaryColor, sanitizeDictionaryIcon } from '@open-mercato/core/modules/dictionaries/lib/utils'
import { findWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { ensureCustomFieldDefinitions } from '@open-mercato/core/modules/entities/lib/field-definitions'
import { CustomFieldEntityConfig, CustomFieldValue } from '@open-mercato/core/modules/entities/data/entities'
import { setRecordCustomFields } from '@open-mercato/core/modules/entities/lib/helpers'
import {
  ResourcesResource,
  ResourcesResourceActivity,
  ResourcesResourceTag,
  ResourcesResourceTagAssignment,
  ResourcesResourceType,
} from '../data/entities'
import { E } from '#generated/entities.ids.generated'
import { isDictionariesModuleEnabled } from './optionalModules'
import {
  RESOURCES_RESOURCE_CUSTOM_FIELD_SETS,
  RESOURCES_RESOURCE_FIELDSET_DENTAL_CHAIR,
  RESOURCES_RESOURCE_FIELDSETS,
  RESOURCES_RESOURCE_FIELDSET_HAIR_KIT,
  RESOURCES_RESOURCE_FIELDSET_LAPTOP,
  RESOURCES_RESOURCE_FIELDSET_ROOM,
  RESOURCES_RESOURCE_FIELDSET_SEAT,
  RESOURCES_RESOURCE_FIELDSET_VEHICLE,
  resolveResourcesResourceFieldsetCode,
} from './resourceCustomFields'
import { RESOURCES_CAPACITY_UNIT_DEFAULTS, RESOURCES_CAPACITY_UNIT_DICTIONARY_KEY } from './capacityUnits'

export type ResourcesSeedScope = { tenantId: string; organizationId: string }

type DictionarySeedEntry = {
  value: string
  label?: string
  color?: string | null
  icon?: string | null
}

type ResourcesResourceTypeSeed = {
  key: string
  name: string
  description?: string | null
  appearanceIcon?: string | null
  appearanceColor?: string | null
}

type ResourcesResourceTagSeed = {
  key: string
  slug: string
  label: string
  color?: string | null
  description?: string | null
}

type ResourcesResourceSeed = {
  key: string
  name: string
  typeKey?: string | null
  tagKeys: string[]
}

type ResourcesResourceActivitySeed = {
  resourceKey: string
  activityType: string
  subject?: string | null
  body?: string | null
  appearanceIcon?: string | null
  appearanceColor?: string | null
  authorUserId?: string | null
  daysAgo?: number
  customFields?: Record<string, string | number | boolean | null>
}

const RESOURCES_ACTIVITY_TYPE_DICTIONARY_KEY = 'resources.activity-types'
const RESOURCES_ADDRESS_TYPE_DICTIONARY_KEY = 'resources.address-types'

const RESOURCES_ACTIVITY_TYPE_DEFAULTS: DictionarySeedEntry[] = [
  { value: 'Planned maintenance', label: 'Planned maintenance', icon: 'lucide:calendar-cog', color: '#2563eb' },
  { value: 'Undergoing maintenance', label: 'Undergoing maintenance', icon: 'lucide:wrench', color: '#f59e0b' },
  { value: 'Maintenance completed', label: 'Maintenance completed', icon: 'lucide:check-circle-2', color: '#16a34a' },
  { value: 'Inspection scheduled', label: 'Inspection scheduled', icon: 'lucide:clipboard-check', color: '#0ea5e9' },
  { value: 'Calibration', label: 'Calibration', icon: 'lucide:gauge', color: '#6366f1' },
  { value: 'Out of service', label: 'Out of service', icon: 'lucide:ban', color: '#ef4444' },
  { value: 'Back in service', label: 'Back in service', icon: 'lucide:refresh-ccw', color: '#22c55e' },
]

const RESOURCES_ADDRESS_TYPE_DEFAULTS: DictionarySeedEntry[] = [
  { value: 'main address', label: 'Main address' },
  { value: 'alternative address', label: 'Alternative address' },
  { value: 'current address', label: 'Current address' },
]

async function ensureResourceFieldsetConfig(em: EntityManager, scope: ResourcesSeedScope) {
  const now = new Date()
  let config = await em.findOne(CustomFieldEntityConfig, {
    entityId: E.resources.resources_resource,
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
  })
  if (!config) {
    config = em.create(CustomFieldEntityConfig, {
      entityId: E.resources.resources_resource,
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
  }
  config.configJson = {
    fieldsets: RESOURCES_RESOURCE_FIELDSETS,
    singleFieldsetPerRecord: true,
  }
  config.isActive = true
  config.updatedAt = now
  em.persist(config)
}

async function ensureResourceCustomFields(em: EntityManager, scope: ResourcesSeedScope) {
  await ensureResourceFieldsetConfig(em, scope)
  await ensureCustomFieldDefinitions(em, RESOURCES_RESOURCE_CUSTOM_FIELD_SETS, {
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
  })
  await em.flush()
}

export async function seedResourcesCapacityUnits(
  em: EntityManager,
  scope: ResourcesSeedScope,
) {
  let dictionary = await em.findOne(Dictionary, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    key: RESOURCES_CAPACITY_UNIT_DICTIONARY_KEY,
    deletedAt: null,
  })
  if (!dictionary) {
    dictionary = em.create(Dictionary, {
      key: RESOURCES_CAPACITY_UNIT_DICTIONARY_KEY,
      name: 'Resource capacity units',
      description: 'Units for resource capacity (spots, units, quantity, etc.).',
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      isSystem: true,
      isActive: true,
      managerVisibility: 'default' satisfies DictionaryManagerVisibility,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    em.persist(dictionary)
    await em.flush()
  }

  const existingEntries = await em.find(DictionaryEntry, {
    dictionary,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
  })
  const existingMap = new Map(existingEntries.map((entry) => [entry.normalizedValue, entry]))
  for (const unit of RESOURCES_CAPACITY_UNIT_DEFAULTS) {
    const normalized = unit.value.trim().toLowerCase()
    if (!normalized || existingMap.has(normalized)) continue
    const entry = em.create(DictionaryEntry, {
      dictionary,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      value: unit.value,
      normalizedValue: normalized,
      label: unit.label,
      color: null,
      icon: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    em.persist(entry)
  }
  await em.flush()
}

async function ensureResourcesDictionary(
  em: EntityManager,
  scope: ResourcesSeedScope,
  definition: { key: string; name: string; description: string },
): Promise<Dictionary> {
  let dictionary = await em.findOne(Dictionary, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    key: definition.key,
    deletedAt: null,
  })
  if (!dictionary) {
    dictionary = em.create(Dictionary, {
      key: definition.key,
      name: definition.name,
      description: definition.description,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      isSystem: true,
      isActive: true,
      managerVisibility: 'default' satisfies DictionaryManagerVisibility,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    em.persist(dictionary)
    await em.flush()
  }
  return dictionary
}

export async function seedResourcesActivityTypes(
  em: EntityManager,
  scope: ResourcesSeedScope,
) {
  const dictionary = await ensureResourcesDictionary(em, scope, {
    key: RESOURCES_ACTIVITY_TYPE_DICTIONARY_KEY,
    name: 'Resource activity types',
    description: 'Activity types for resource timelines (maintenance, inspections, etc.).',
  })
  const existingEntries = await em.find(DictionaryEntry, {
    dictionary,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
  })
  const existingByValue = new Map(existingEntries.map((entry) => [entry.normalizedValue, entry]))
  for (const seed of RESOURCES_ACTIVITY_TYPE_DEFAULTS) {
    const value = seed.value.trim()
    if (!value) continue
    const normalizedValue = normalizeDictionaryValue(value)
    if (!normalizedValue) continue
    const color = sanitizeDictionaryColor(seed.color)
    const icon = sanitizeDictionaryIcon(seed.icon)
    const existing = existingByValue.get(normalizedValue)
    if (existing) {
      let updated = false
      if (!existing.label?.trim() && (seed.label ?? '').trim()) {
        existing.label = (seed.label ?? value).trim()
        updated = true
      }
      if (color !== undefined && existing.color !== color) {
        existing.color = color
        updated = true
      }
      if (icon !== undefined && existing.icon !== icon) {
        existing.icon = icon
        updated = true
      }
      if (updated) {
        existing.updatedAt = new Date()
        em.persist(existing)
      }
      continue
    }
    const entry = em.create(DictionaryEntry, {
      dictionary,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      value,
      normalizedValue,
      label: (seed.label ?? value).trim(),
      color: color ?? null,
      icon: icon ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    em.persist(entry)
  }
  await em.flush()
}

export async function seedResourcesAddressTypes(
  em: EntityManager,
  scope: ResourcesSeedScope,
) {
  const dictionary = await ensureResourcesDictionary(em, scope, {
    key: RESOURCES_ADDRESS_TYPE_DICTIONARY_KEY,
    name: 'Resource address types',
    description: 'Address types for resources (main, alternative, current).',
  })
  const existingEntries = await em.find(DictionaryEntry, {
    dictionary,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
  })
  const existingByValue = new Map(existingEntries.map((entry) => [entry.normalizedValue, entry]))
  for (const seed of RESOURCES_ADDRESS_TYPE_DEFAULTS) {
    const value = seed.value.trim()
    if (!value) continue
    const normalizedValue = normalizeDictionaryValue(value)
    if (!normalizedValue) continue
    const existing = existingByValue.get(normalizedValue)
    if (existing) {
      if (!existing.label?.trim() && (seed.label ?? '').trim()) {
        existing.label = (seed.label ?? value).trim()
        existing.updatedAt = new Date()
        em.persist(existing)
      }
      continue
    }
    const entry = em.create(DictionaryEntry, {
      dictionary,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      value,
      normalizedValue,
      label: (seed.label ?? value).trim(),
      color: null,
      icon: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    em.persist(entry)
  }
  await em.flush()
}

function normalizeAssetTag(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return 'RESOURCE'
  const upper = trimmed.toUpperCase()
  const normalized = upper.replace(/[^A-Z0-9]+/g, '-').replace(/(?:^-+|-+$)/g, '')
  return normalized || 'RESOURCE'
}

function buildBaseResourceCustomValues(
  resourceName: string,
  seedKey?: string | null,
): Record<string, string | number | boolean | null> {
  const tagSource = seedKey?.trim().length ? seedKey : resourceName
  const assetTag = normalizeAssetTag(tagSource ?? resourceName)
  return {
    asset_tag: assetTag,
    owner: 'Üzemeltetés',
    warranty_expires: '2026-12-31',
    ops_notes: `Mintaadat: ${resourceName}.`,
  }
}

function buildResourceTypeCustomValues(
  fieldsetCode: string,
  seedKey?: string | null,
): Record<string, string | number | boolean | null> {
  switch (fieldsetCode) {
    case RESOURCES_RESOURCE_FIELDSET_ROOM:
      return {
        room_floor: '1',
        room_zone: 'Északi szárny',
        room_projector: true,
        room_whiteboard: true,
        room_access_notes: '18 óra után belépőkártya szükséges.',
      }
    case RESOURCES_RESOURCE_FIELDSET_LAPTOP: {
      const serialSource = seedKey?.trim().length ? seedKey : 'resource'
      return {
        laptop_serial: `LT-${normalizeAssetTag(serialSource)}`,
        laptop_cpu: 'Intel i7',
        laptop_ram_gb: 16,
        laptop_storage_gb: 512,
        laptop_os: 'windows',
        laptop_accessories: 'Dokkolóállomás, töltő, tartalék egér.',
      }
    }
    case RESOURCES_RESOURCE_FIELDSET_SEAT:
      return {
        seat_style: 'standard',
        seat_heated: false,
        seat_positioning: 'Hosszabb kezelésekhez állítsa be a fejtámlát.',
      }
    case RESOURCES_RESOURCE_FIELDSET_HAIR_KIT:
      return {
        kit_inventory: 'Olló, hajvágógép, fésűkészlet, beterítő, permetezőflakon.',
        kit_restock_cycle: 'Havonta',
        kit_maintenance: 'A hajvágógép pengéit negyedévente cserélni kell.',
      }
    case RESOURCES_RESOURCE_FIELDSET_DENTAL_CHAIR:
      return {
        chair_model: 'DX-300',
        chair_ultrasonic: true,
        chair_last_disinfected: '2025-01-01',
        chair_inspection_notes: 'Havi ellenőrzés ütemezve.',
      }
    case RESOURCES_RESOURCE_FIELDSET_VEHICLE:
      return buildVehicleCustomValues(seedKey)
    default:
      return {}
  }
}

type VehicleSeedDetails = {
  model: string
  plate: string
  fuelType: string
  mileageKm: number
  lastService: string
}

const VEHICLE_SEED_DETAILS: Record<string, VehicleSeedDetails> = {
  'company-car-1': {
    model: 'Tesla Model 3',
    plate: 'AA BC-123',
    fuelType: 'electric',
    mileageKm: 18240,
    lastService: '2025-02-18',
  },
  'company-car-2': {
    model: 'Volvo XC40 Recharge',
    plate: 'AB DE-456',
    fuelType: 'electric',
    mileageKm: 22610,
    lastService: '2024-12-05',
  },
}

function buildVehicleCustomValues(seedKey?: string | null): Record<string, string | number | boolean | null> {
  const details = seedKey ? VEHICLE_SEED_DETAILS[seedKey] : undefined
  if (!details) {
    return {
      vehicle_plate: 'OM-2034',
      vehicle_model: 'Polestar 2',
      vehicle_fuel_type: 'electric',
      vehicle_mileage_km: 18200,
      vehicle_last_service: '2025-02-18',
    }
  }
  return {
    vehicle_plate: details.plate,
    vehicle_model: details.model,
    vehicle_fuel_type: details.fuelType,
    vehicle_mileage_km: details.mileageKm,
    vehicle_last_service: details.lastService,
  }
}

async function fillMissingResourceCustomFields(
  em: EntityManager,
  scope: ResourcesSeedScope,
  resource: ResourcesResource,
  customValues: Record<string, string | number | boolean | null>,
) {
  const keys = Object.keys(customValues)
  if (!keys.length) return
  const existingValues = await em.find(CustomFieldValue, {
    entityId: E.resources.resources_resource,
    recordId: resource.id,
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
    fieldKey: { $in: keys },
  })
  const existingKeys = new Set(existingValues.map((value) => value.fieldKey))
  const missingValues: Record<string, string | number | boolean | null> = {}
  for (const key of keys) {
    if (!existingKeys.has(key)) {
      missingValues[key] = customValues[key] ?? null
    }
  }
  if (Object.keys(missingValues).length === 0) return
  await setRecordCustomFields(em, {
    entityId: E.resources.resources_resource,
    recordId: resource.id,
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
    values: missingValues,
  })
}

async function fillMissingResourceActivityCustomFields(
  em: EntityManager,
  scope: ResourcesSeedScope,
  activity: ResourcesResourceActivity,
  customValues: Record<string, string | number | boolean | null>,
) {
  const keys = Object.keys(customValues)
  if (!keys.length) return
  const existingValues = await em.find(CustomFieldValue, {
    entityId: E.resources.resources_resource_activity,
    recordId: activity.id,
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
    fieldKey: { $in: keys },
  })
  const existingKeys = new Set(existingValues.map((value) => value.fieldKey))
  const missingValues: Record<string, string | number | boolean | null> = {}
  for (const key of keys) {
    if (!existingKeys.has(key)) {
      missingValues[key] = customValues[key] ?? null
    }
  }
  if (Object.keys(missingValues).length === 0) return
  await setRecordCustomFields(em, {
    entityId: E.resources.resources_resource_activity,
    recordId: activity.id,
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
    values: missingValues,
  })
}

const RESOURCE_TYPE_SEEDS: ResourcesResourceTypeSeed[] = [
  {
    key: 'meeting_room',
    name: 'Tárgyaló',
    description: 'Közös munkára alkalmas tér audiovizuális felszereléssel.',
    appearanceIcon: 'lucide:video',
    appearanceColor: '#2563eb',
  },
  {
    key: 'focus_room',
    name: 'Csendes szoba',
    description: 'Csendes helyiség elmélyült munkához.',
    appearanceIcon: 'lucide:door-closed',
    appearanceColor: '#0ea5e9',
  },
  {
    key: 'laptop',
    name: 'Fejlesztői laptop',
    description: 'Hordozható számítógép a fejlesztőcsapat számára.',
    appearanceIcon: 'lucide:cpu',
    appearanceColor: '#14b8a6',
  },
  {
    key: 'company_car',
    name: 'Céges autó',
    description: 'Közös használatú jármű ügyféllátogatásokhoz és ügyintézéshez.',
    appearanceIcon: 'lucide:car',
    appearanceColor: '#7c3aed',
  },
]

const TAG_SEEDS: ResourcesResourceTagSeed[] = [
  { key: 'room', slug: 'room', label: 'Helyiség', color: '#1d4ed8' },
  { key: 'focus', slug: 'focus', label: 'Elmélyült munka', color: '#0f766e' },
  { key: 'tech', slug: 'tech', label: 'Technika', color: '#2563eb' },
  { key: 'equipment', slug: 'equipment', label: 'Eszköz', color: '#6b21a8' },
  { key: 'vehicle', slug: 'vehicle', label: 'Jármű', color: '#7c3aed' },
  { key: 'collaboration', slug: 'collaboration', label: 'Együttműködés', color: '#14b8a6' },
]

const RESOURCE_SEEDS: ResourcesResourceSeed[] = [
  { key: 'meeting-room-a', name: 'A tárgyaló', typeKey: 'meeting_room', tagKeys: ['room', 'collaboration'] },
  { key: 'meeting-room-b', name: 'B tárgyaló', typeKey: 'meeting_room', tagKeys: ['room', 'collaboration'] },
  { key: 'focus-room-1', name: '1. csendes szoba', typeKey: 'focus_room', tagKeys: ['room', 'focus'] },
  { key: 'focus-room-2', name: '2. csendes szoba', typeKey: 'focus_room', tagKeys: ['room', 'focus'] },
  { key: 'engineering-laptop-1', name: '1. fejlesztői laptop', typeKey: 'laptop', tagKeys: ['tech', 'equipment'] },
  { key: 'engineering-laptop-2', name: '2. fejlesztői laptop', typeKey: 'laptop', tagKeys: ['tech', 'equipment'] },
  { key: 'company-car-1', name: 'Tesla Model 3 - AA BC-123', typeKey: 'company_car', tagKeys: ['vehicle'] },
  { key: 'company-car-2', name: 'Volvo XC40 Recharge - AB DE-456', typeKey: 'company_car', tagKeys: ['vehicle'] },
]

const RESOURCE_ACTIVITY_SEEDS: ResourcesResourceActivitySeed[] = [
  {
    resourceKey: 'meeting-room-a',
    activityType: 'Inspection scheduled',
    subject: 'Audiovizuális eszközök ellenőrzése',
    body: 'Negyedéves AV-ellenőrzés egyeztetve a létesítménygazdálkodással.',
    appearanceIcon: 'lucide:clipboard-check',
    appearanceColor: '#0ea5e9',
    daysAgo: 10,
    customFields: {
      activity_priority: 'normal',
      work_order: 'WO-1021',
      requires_follow_up: true,
    },
  },
  {
    resourceKey: 'engineering-laptop-1',
    activityType: 'Calibration',
    subject: 'Akkumulátor-állapot kalibrálása',
    body: 'Az akkumulátor kalibrálása az operációs rendszer frissítése után elkészült.',
    appearanceIcon: 'lucide:gauge',
    appearanceColor: '#6366f1',
    daysAgo: 4,
    customFields: {
      activity_priority: 'low',
      work_order: 'WO-1148',
      requires_follow_up: false,
    },
  },
  {
    resourceKey: 'company-car-1',
    activityType: 'Maintenance completed',
    subject: 'Gumiabroncsok felcserélése elkészült',
    body: 'A felcserélés megtörtént, a guminyomás az előírás szerint beállítva.',
    appearanceIcon: 'lucide:check-circle-2',
    appearanceColor: '#16a34a',
    daysAgo: 22,
    customFields: {
      activity_priority: 'high',
      work_order: 'WO-0987',
      requires_follow_up: false,
    },
  },
]

export async function seedResourcesResourceExamples(
  em: EntityManager,
  scope: ResourcesSeedScope,
) {
  const now = new Date()
  if (isDictionariesModuleEnabled()) await seedResourcesActivityTypes(em, scope)
  await ensureResourceCustomFields(em, scope)
  const typeNames = RESOURCE_TYPE_SEEDS.map((seed) => seed.name)
  const existingTypes = await findWithDecryption(
    em,
    ResourcesResourceType,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      name: { $in: typeNames },
      deletedAt: null,
    },
    undefined,
    scope,
  )
  const typeByName = new Map(existingTypes.map((type) => [type.name.toLowerCase(), type]))
  const typeByKey = new Map<string, ResourcesResourceType>()
  for (const seed of RESOURCE_TYPE_SEEDS) {
    const existing = typeByName.get(seed.name.toLowerCase())
    if (existing) {
      if (!existing.appearanceIcon && seed.appearanceIcon) {
        existing.appearanceIcon = seed.appearanceIcon
      }
      if (!existing.appearanceColor && seed.appearanceColor) {
        existing.appearanceColor = seed.appearanceColor
      }
      if (existing.appearanceIcon || existing.appearanceColor) {
        existing.updatedAt = now
        em.persist(existing)
      }
      typeByKey.set(seed.key, existing)
      continue
    }
    const record = em.create(ResourcesResourceType, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      name: seed.name,
      description: seed.description ?? null,
      appearanceIcon: seed.appearanceIcon ?? null,
      appearanceColor: seed.appearanceColor ?? null,
      createdAt: now,
      updatedAt: now,
    })
    em.persist(record)
    typeByKey.set(seed.key, record)
  }
  await em.flush()

  const allTypes = await findWithDecryption(
    em,
    ResourcesResourceType,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      deletedAt: null,
    },
    undefined,
    scope,
  )
  const typeNameById = new Map(allTypes.map((type) => [type.id, type.name]))

  const tagSlugs = TAG_SEEDS.map((seed) => seed.slug)
  const existingTags = await findWithDecryption(
    em,
    ResourcesResourceTag,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      slug: { $in: tagSlugs },
    },
    undefined,
    scope,
  )
  const tagBySlug = new Map(existingTags.map((tag) => [tag.slug.toLowerCase(), tag]))
  const tagByKey = new Map<string, ResourcesResourceTag>()
  for (const seed of TAG_SEEDS) {
    const existing = tagBySlug.get(seed.slug.toLowerCase())
    if (existing) {
      tagByKey.set(seed.key, existing)
      continue
    }
    const tag = em.create(ResourcesResourceTag, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      slug: seed.slug,
      label: seed.label,
      color: seed.color ?? null,
      description: seed.description ?? null,
      createdAt: now,
      updatedAt: now,
    })
    em.persist(tag)
    tagByKey.set(seed.key, tag)
  }
  await em.flush()

  const resourceNames = RESOURCE_SEEDS.map((seed) => seed.name)
  const existingResources = await findWithDecryption(
    em,
    ResourcesResource,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      name: { $in: resourceNames },
      deletedAt: null,
    },
    undefined,
    scope,
  )
  const resourceByName = new Map(existingResources.map((resource) => [resource.name.toLowerCase(), resource]))
  const resourceByKey = new Map<string, ResourcesResource>()
  for (const seed of RESOURCE_SEEDS) {
    const seedType = seed.typeKey ? typeByKey.get(seed.typeKey) ?? null : null
    const seedFieldsetCode = resolveResourcesResourceFieldsetCode(seedType?.name ?? seed.name)
    const existing = resourceByName.get(seed.name.toLowerCase())
    if (existing) {
      let touched = false
      if (!existing.resourceTypeId && seedType?.id) {
        existing.resourceTypeId = seedType.id
        touched = true
      }
      if (!existing.customFieldsetCode) {
        existing.customFieldsetCode = seedFieldsetCode
        touched = true
      }
      if (touched) {
        existing.updatedAt = now
        em.persist(existing)
      }
      resourceByKey.set(seed.key, existing)
      continue
    }
    const resource = em.create(ResourcesResource, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      name: seed.name,
      resourceTypeId: seedType?.id ?? null,
      customFieldsetCode: seedFieldsetCode,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    em.persist(resource)
    resourceByKey.set(seed.key, resource)
  }
  await em.flush()

  const resourcesInScope = await findWithDecryption(
    em,
    ResourcesResource,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      deletedAt: null,
    },
    undefined,
    scope,
  )
  const seedKeyByName = new Map(RESOURCE_SEEDS.map((seed) => [seed.name.toLowerCase(), seed.key]))
  for (const resource of resourcesInScope) {
    const resourceName = resource.name ?? 'Resource'
    const seedKey = seedKeyByName.get(resourceName.toLowerCase()) ?? null
    const typeName = resource.resourceTypeId ? typeNameById.get(resource.resourceTypeId) ?? null : null
    const fieldsetCode = resolveResourcesResourceFieldsetCode(typeName ?? resourceName)
    const customValues = {
      ...buildBaseResourceCustomValues(resourceName, seedKey),
      ...buildResourceTypeCustomValues(fieldsetCode, seedKey),
    }
    await fillMissingResourceCustomFields(em, scope, resource, customValues)
  }

  const activityDate = (daysAgo?: number) => {
    const date = new Date(now)
    if (typeof daysAgo === 'number') {
      date.setDate(date.getDate() - daysAgo)
    }
    return date
  }

  const resourceIds = Array.from(resourceByKey.values())
    .map((resource) => resource.id)
    .filter((id): id is string => typeof id === 'string')

  if (resourceIds.length > 0) {
    const existingActivities = await findWithDecryption(
      em,
      ResourcesResourceActivity,
      {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        resource: { $in: resourceIds },
      },
      { populate: ['resource'] },
      scope,
    )
    const activityByKey = new Map<string, ResourcesResourceActivity>()
    for (const activity of existingActivities) {
      const resourceId = typeof activity.resource === 'string' ? activity.resource : activity.resource.id
      const subject = activity.subject?.trim().toLowerCase() ?? ''
      const body = activity.body?.trim().toLowerCase() ?? ''
      const occurredAt = activity.occurredAt ? activity.occurredAt.toISOString().slice(0, 10) : ''
      const key = `${resourceId}:${activity.activityType}:${subject}:${body}:${occurredAt}`
      activityByKey.set(key, activity)
    }

    for (const seed of RESOURCE_ACTIVITY_SEEDS) {
      const resource = resourceByKey.get(seed.resourceKey)
      if (!resource) continue
      const resourceId = resource.id
      const occurredAt = activityDate(seed.daysAgo)
      const subject = seed.subject?.trim() ?? null
      const body = seed.body?.trim() ?? null
      const key = `${resourceId}:${seed.activityType}:${subject?.toLowerCase() ?? ''}:${body?.toLowerCase() ?? ''}:${occurredAt.toISOString().slice(0, 10)}`
      const existing = activityByKey.get(key)
      if (existing) {
        if (seed.customFields) {
          await fillMissingResourceActivityCustomFields(em, scope, existing, seed.customFields)
        }
        continue
      }
      const activity = em.create(ResourcesResourceActivity, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        resource: em.getReference(ResourcesResource, resourceId),
        activityType: seed.activityType,
        subject,
        body,
        occurredAt,
        authorUserId: seed.authorUserId ?? null,
        appearanceIcon: seed.appearanceIcon ?? null,
        appearanceColor: seed.appearanceColor ?? null,
        createdAt: now,
        updatedAt: now,
      })
      em.persist(activity)
      activityByKey.set(key, activity)
      if (seed.customFields) {
        await em.flush()
        await fillMissingResourceActivityCustomFields(em, scope, activity, seed.customFields)
      }
    }
    await em.flush()
  }

  const resourceList = Array.from(resourceByKey.values())
  if (resourceList.length > 0) {
    const existingAssignments = await findWithDecryption(
      em,
      ResourcesResourceTagAssignment,
      {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        resource: { $in: resourceList.map((resource) => resource.id) },
      },
      { populate: ['resource', 'tag'] },
      scope,
    )
    const assignmentMap = new Map<string, Set<string>>()
    for (const assignment of existingAssignments) {
      const resourceId = assignment.resource?.id
      const tagId = assignment.tag?.id
      if (!resourceId || !tagId) continue
      const set = assignmentMap.get(resourceId) ?? new Set<string>()
      set.add(tagId)
      assignmentMap.set(resourceId, set)
    }

    for (const seed of RESOURCE_SEEDS) {
      const resource = resourceByKey.get(seed.key)
      if (!resource) continue
      const existing = assignmentMap.get(resource.id) ?? new Set<string>()
      for (const tagKey of seed.tagKeys) {
        const tag = tagByKey.get(tagKey)
        if (!tag || existing.has(tag.id)) continue
        const assignment = em.create(ResourcesResourceTagAssignment, {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          resource: em.getReference(ResourcesResource, resource.id),
          tag: em.getReference(ResourcesResourceTag, tag.id),
          createdAt: now,
          updatedAt: now,
        })
        em.persist(assignment)
        existing.add(tag.id)
      }
      assignmentMap.set(resource.id, existing)
    }
    await em.flush()
  }
}
