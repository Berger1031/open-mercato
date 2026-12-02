import { randomUUID } from "node:crypto";
import path from "node:path";
import { promises as fs } from "node:fs";
import type { EntityManager } from "@mikro-orm/postgresql";
import type { AwilixContainer } from "awilix";
import { SalesChannel } from "@open-mercato/core/modules/sales/data/entities";
import { isSalesModuleAvailable } from "../lib/salesModuleAvailability";
import {
  CatalogOffer,
  CatalogPriceKind,
  CatalogProduct,
  CatalogProductCategory,
  CatalogProductCategoryAssignment,
  CatalogProductPrice,
  CatalogProductVariant,
} from "../data/entities";
import { DefaultDataEngine } from "@open-mercato/shared/lib/data/engine";
import {
  ensureCustomFieldDefinitions,
  type FieldSetInput,
} from "@open-mercato/core/modules/entities/lib/field-definitions";
import { CustomFieldEntityConfig } from "@open-mercato/core/modules/entities/data/entities";
import { rebuildCategoryHierarchyForOrganization } from "../lib/categoryHierarchy";
import { defineFields, cf } from "@open-mercato/shared/modules/dsl";
import { E } from "#generated/entities.ids.generated";
import { SalesTaxRate } from "@open-mercato/core/modules/sales/data/entities";
import {
  Attachment,
  AttachmentPartition,
} from "@open-mercato/core/modules/attachments/data/entities";
import {
  ensureDefaultPartitions,
  resolveDefaultPartitionCode,
} from "@open-mercato/core/modules/attachments/lib/partitions";
import { storePartitionFile } from "@open-mercato/core/modules/attachments/lib/storage";
import { mergeAttachmentMetadata } from "@open-mercato/core/modules/attachments/lib/metadata";
import {
  buildAttachmentFileUrl,
  buildAttachmentImageUrl,
  slugifyAttachmentFileName,
} from "@open-mercato/core/modules/attachments/lib/imageUrls";
import { canonicalizeUnitCode } from "../lib/unitCodes";
import { createLogger } from '@open-mercato/shared/lib/logger';

const logger = createLogger('catalog');

type SeedScope = { tenantId: string; organizationId: string };

const EXAMPLES_MEDIA_ROOT = path.join(process.cwd(), "public", "examples");

function detectMimeType(fileName: string): string {
  const ext = fileName.toLowerCase().split(".").pop() || "";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  return "application/octet-stream";
}

async function ensureAttachmentPartition(
  em: EntityManager,
  code: string,
): Promise<AttachmentPartition> {
  let partition = await em.findOne(AttachmentPartition, { code, tenantId: null, organizationId: null });
  if (!partition) {
    await ensureDefaultPartitions(em);
    partition = await em.findOne(AttachmentPartition, { code, tenantId: null, organizationId: null });
  }
  if (!partition) {
    throw new Error(`Attachment partition "${code}" is not configured.`);
  }
  return partition;
}

async function attachMediaFromExamples(
  em: EntityManager,
  scope: SeedScope,
  entityId: string,
  recordId: string,
  mediaSeeds?: MediaSeed[],
): Promise<Array<{ id: string; imageUrl: string }>> {
  if (!mediaSeeds?.length) return [];
  const partitionCode = resolveDefaultPartitionCode(entityId);
  const partition = await ensureAttachmentPartition(em, partitionCode);
  const results: Array<{ id: string; imageUrl: string }> = [];
  for (const media of mediaSeeds) {
    const sourcePath = path.join(EXAMPLES_MEDIA_ROOT, media.file);
    let buffer: Buffer;
    try {
      buffer = await fs.readFile(sourcePath);
    } catch (error) {
      logger.warn('catalog.seed example media missing', { sourcePath });
      continue;
    }
    const stored = await storePartitionFile({
      partitionCode: partition.code,
      orgId: scope.organizationId,
      tenantId: scope.tenantId,
      fileName: media.file,
      buffer,
    });
    const attachmentId = randomUUID();
    const slug = slugifyAttachmentFileName(media.file, "media");
    const metadata = mergeAttachmentMetadata(null, {
      assignments: [{ type: entityId, id: recordId }],
    });
    const attachment = em.create(Attachment, {
      id: attachmentId,
      entityId,
      recordId,
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      partitionCode: partition.code,
      fileName: media.file,
      mimeType: detectMimeType(media.file),
      fileSize: buffer.length,
      storageDriver: partition.storageDriver || "local",
      storagePath: stored.storagePath,
      storageMetadata: metadata,
      url: buildAttachmentFileUrl(attachmentId),
    });
    em.persist(attachment);
    results.push({
      id: attachmentId,
      imageUrl: buildAttachmentImageUrl(attachmentId, { slug }),
    });
  }
  return results;
}

const PRODUCT_FIELDSETS = [
  {
    code: "fashion_mens_footwear",
    label: "Divat · Férfi · Lábbeli",
    icon: "carbon:sneaker",
    description:
      "Anyag-, szerkezet- és ápolási adatok férfi sportcipőkhöz.",
    groups: [
      { code: "identity", title: "Azonosítás" },
      { code: "materials", title: "Anyagok és kivitelezés" },
      { code: "care", title: "Ápolási útmutató" },
    ],
  },
  {
    code: "fashion_womens_dresses",
    label: "Divat · Női · Ruhák és overallok",
    icon: "solar:dress-linear",
    description: "Szabás-, anyag- és ápolási adatok női ruházathoz.",
    groups: [
      { code: "identity", title: "Azonosítás" },
      { code: "materials", title: "Anyagok" },
      { code: "fit", title: "Szabás és hossz" },
      { code: "care", title: "Ápolási útmutató" },
    ],
  },
  {
    code: "service_schedule",
    label: "Szolgáltatások · Időpontfoglalás",
    icon: "solar:calendar-linear",
    description:
      "Időbeosztási, előkészítési és teljesítési adatok szolgáltatásokhoz.",
    groups: [
      { code: "identity", title: "Azonosítás" },
      { code: "timing", title: "Időzítési szabályok" },
      { code: "resources", title: "Erőforrások és teljesítés" },
    ],
  },
] as const;

const VARIANT_FIELDSETS = [
  {
    code: "fashion_mens_footwear",
    label: "Divat · Férfi · Lábbeli",
    icon: "carbon:sneaker",
    description: "Változatszintű méretadatok férfi lábbelikhez.",
    groups: [
      { code: "fit", title: "Méret" },
      { code: "finish", title: "Kivitel" },
    ],
  },
  {
    code: "fashion_womens_dresses",
    label: "Divat · Női · Ruhák és overallok",
    icon: "solar:dress-linear",
    description: "Változatszintű méretadatok női ruházathoz.",
    groups: [
      { code: "fit", title: "Méret" },
      { code: "finish", title: "Kivitel" },
    ],
  },
  {
    code: "service_schedule",
    label: "Szolgáltatások · Időpontfoglalás",
    icon: "solar:calendar-linear",
    description:
      "Szolgáltató-, időtartam- és helyszínadatok az idősávokhoz.",
    groups: [
      { code: "provider", title: "Szolgáltató" },
      { code: "environment", title: "Helyszín" },
    ],
  },
] as const;

const CUSTOM_FIELD_SETS: FieldSetInput[] = [
  defineFields(E.catalog.catalog_product, [
    cf.text("style_code", {
      label: "Fazonkód",
      description: "A termékmenedzsmenttel közös hivatkozási kód.",
      filterable: true,
      fieldset: "fashion_mens_footwear",
      group: { code: "identity" },
    }),
    cf.select(
      "upper_material",
      ["engineered_knit", "full_grain_leather", "recycled_mesh"],
      {
        label: "Felsőrész anyaga",
        fieldset: "fashion_mens_footwear",
        group: { code: "materials" },
        filterable: true,
      },
    ),
    cf.select("cushioning_profile", ["responsive", "plush", "stability"], {
      label: "Párnázás típusa",
      fieldset: "fashion_mens_footwear",
      group: { code: "materials" },
    }),
    cf.multiline("care_notes", {
      label: "Ápolási megjegyzések",
      editor: "markdown",
      fieldset: "fashion_mens_footwear",
      group: { code: "care" },
    }),
  ]),
  defineFields(E.catalog.catalog_product, [
    cf.select("silhouette", ["wrap", "column", "fit_and_flare", "jumpsuit"], {
      label: "Szabásvonal",
      fieldset: "fashion_womens_dresses",
      group: { code: "identity" },
      filterable: true,
    }),
    cf.select("fabric_mix", ["silk_blend", "recycled_poly", "linen", "cupro"], {
      label: "Anyagösszetétel",
      fieldset: "fashion_womens_dresses",
      group: { code: "materials" },
    }),
    cf.select("occasion_ready", ["daytime", "evening", "resort"], {
      label: "Alkalom",
      fieldset: "fashion_womens_dresses",
      group: { code: "fit" },
    }),
    cf.multiline("finishing_details", {
      label: "Kidolgozási részletek",
      editor: "markdown",
      fieldset: "fashion_womens_dresses",
      group: { code: "care" },
    }),
  ]),
  defineFields(E.catalog.catalog_product_variant, [
    cf.integer("shoe_size", {
      label: "US méret",
      fieldset: "fashion_mens_footwear",
      group: { code: "fit" },
      filterable: true,
    }),
    cf.select("shoe_width", ["B", "D", "EE"], {
      label: "Szélesség",
      fieldset: "fashion_mens_footwear",
      group: { code: "fit" },
    }),
    cf.text("colorway", {
      label: "Színvariáció",
      fieldset: "fashion_mens_footwear",
      group: { code: "finish" },
    }),
  ]),
  defineFields(E.catalog.catalog_product_variant, [
    cf.integer("numeric_size", {
      label: "Számozott méret",
      fieldset: "fashion_womens_dresses",
      group: { code: "fit" },
    }),
    cf.select("length_profile", ["mini", "midi", "maxi"], {
      label: "Hossz",
      fieldset: "fashion_womens_dresses",
      group: { code: "fit" },
    }),
    cf.text("color_story", {
      label: "Színvilág",
      fieldset: "fashion_womens_dresses",
      group: { code: "finish" },
    }),
  ]),
  defineFields(E.catalog.catalog_product, [
    cf.integer("service_duration_minutes", {
      label: "Időtartam (perc)",
      description: "Egy szolgáltatási idősáv hossza.",
      fieldset: "service_schedule",
      group: { code: "timing" },
      filterable: true,
      required: true,
    }),
    cf.integer("service_buffer_minutes", {
      label: "Szünet az időpontok között",
      description:
        "Minimális szünet az egymást követő idősávok között (perc).",
      fieldset: "service_schedule",
      group: { code: "timing" },
    }),
    cf.text("service_location", {
      label: "Helyszín / terem",
      description: "A szolgáltatás nyújtásának helye.",
      fieldset: "service_schedule",
      group: { code: "identity" },
    }),
    cf.select(
      "service_resources",
      ["stylist", "therapist", "treatment_room", "wash_station", "steam_room"],
      {
        label: "Szükséges erőforrások",
        description: "A szolgáltatáshoz szükséges munkatársak vagy helyiségek.",
        fieldset: "service_schedule",
        group: { code: "resources" },
        multi: true,
      },
    ),
    cf.boolean("service_remote_available", {
      label: "Távoli alkalom elérhető",
      description:
        "Jelzi, hogy a szolgáltatás távolról vagy online is igénybe vehető-e.",
      fieldset: "service_schedule",
      group: { code: "resources" },
      defaultValue: false,
    }),
  ]),
  defineFields(E.catalog.catalog_product_variant, [
    cf.select("provider_level", ["junior", "senior", "master"], {
      label: "Szakember szintje",
      description: "A kijelölt szakember tapasztalati szintje.",
      fieldset: "service_schedule",
      group: { code: "provider" },
      filterable: true,
    }),
    cf.text("staff_member", {
      label: "Munkatárs",
      description:
        "Annak a munkatársnak a neve (opcionális), aki általában ezt a változatot nyújtja.",
      fieldset: "service_schedule",
      group: { code: "provider" },
    }),
    cf.select("environment_type", ["studio", "suite", "on_site"], {
      label: "Helyszín",
      description: "Az alkalom helyszíne.",
      fieldset: "service_schedule",
      group: { code: "environment" },
    }),
  ]),
];

type CategorySeed = {
  slug: string;
  name: string;
  description?: string;
  children?: CategorySeed[];
};

const CATEGORY_TREE: CategorySeed[] = [
  {
    slug: "fashion",
    name: "Divat",
    description: "Szezonális választék és szakterületi kollekciók.",
    children: [
      {
        slug: "fashion-men",
        name: "Férfi",
        children: [
          {
            slug: "fashion-men-footwear",
            name: "Lábbeli",
            description: "Prémium sportcipők, csizmák és szandálok.",
          },
        ],
      },
      {
        slug: "fashion-women",
        name: "Női",
        children: [
          {
            slug: "fashion-women-dresses-jumpsuits",
            name: "Ruhák és overallok",
            description: "Alkalmi ruhák és szabott overallok.",
          },
        ],
      },
    ],
  },
  {
    slug: "services",
    name: "Szolgáltatások",
    description: "Személyesen és online foglalható szolgáltatások.",
    children: [
      {
        slug: "services-hairdresser",
        name: "Fodrászat",
        description:
          "Szalonszolgáltatások a gyors igazítástól a teljes frizuraátalakításig.",
      },
      {
        slug: "services-massage",
        name: "Masszázs",
        description: "Wellnesskezelések és testkezelések.",
      },
    ],
  },
];

type MediaSeed = {
  file: string;
  title?: string;
};

type VariantSeed = {
  name: string;
  sku: string;
  isDefault?: boolean;
  optionValues?: Record<string, string>;
  prices: {
    regular: number;
    sale?: number;
  };
  customFields?: Record<string, string | number | boolean | null>;
  media?: MediaSeed[];
};

type ProductSeed = {
  title: string;
  handle: string;
  sku?: string;
  description: string;
  categorySlug: string;
  customFieldsetCode: string;
  variantFieldsetCode: string;
  unit: string;
  metadata?: Record<string, unknown>;
  customFields?: Record<string, string | number | boolean | null>;
  media?: MediaSeed[];
  variants: VariantSeed[];
};

const PRODUCT_SEEDS: ProductSeed[] = [
  {
    title: "Atlasz futócipő",
    handle: "atlas-runner-sneaker",
    sku: "ATLAS-RUNNER",
    description:
      "Könnyű aszfaltfutó cipő légáteresztő kötött felsőrésszel, újrahasznosított TPU-erősítéssel és leválasztott sarokrésszel a gördülékeny lépésekért.",
    categorySlug: "fashion-men-footwear",
    customFieldsetCode: "fashion_mens_footwear",
    variantFieldsetCode: "fashion_mens_footwear",
    unit: "pair",
    metadata: { division: "RunLab", season: "SS25" },
    customFields: {
      style_code: "AR-2025",
      upper_material: "engineered_knit",
      cushioning_profile: "responsive",
      care_notes:
        "Minden futás után foltokban tisztítsa, és hagyja levegőn megszáradni. Gépi szárítása kerülendő.",
    },
    media: [{ file: "atlas-runner-midnight-1.png" }],
    variants: [
      {
        name: "Éjkék · US 8",
        sku: "ATLAS-RUN-NAVY-8",
        isDefault: true,
        optionValues: { color: "Éjkék", size: "US 8" },
        prices: { regular: 168, sale: 148 },
        customFields: {
          shoe_size: 8,
          shoe_width: "D",
          colorway: "Éjkék",
        },
        media: [
          { file: "atlas-runner-midnight-1.png" },
          { file: "atlas-runner-midnight-2.png" },
        ],
      },
      {
        name: "Gleccserszürke · US 10",
        sku: "ATLAS-RUN-GLACIER-10",
        optionValues: { color: "Gleccserszürke", size: "US 10" },
        prices: { regular: 168, sale: 138 },
        customFields: {
          shoe_size: 10,
          shoe_width: "EE",
          colorway: "Gleccserszürke",
        },
        media: [
          { file: "atlas-runner-glacier-1.png" },
          { file: "atlas-runner-glacier-2.png" },
        ],
      },
    ],
  },
  {
    title: "Hajnal átlapolt ruha",
    handle: "aurora-wrap-dress",
    sku: "AURORA-WRAP",
    description:
      "Ferdén szabott átlapolt ruha buggyos ujjakkal, matt selyemkeverék anyagból, rejtett belső patentokkal, hogy a ruha az eseményeken is a helyén maradjon.",
    categorySlug: "fashion-women-dresses-jumpsuits",
    customFieldsetCode: "fashion_womens_dresses",
    variantFieldsetCode: "fashion_womens_dresses",
    unit: "unit",
    metadata: { capsule: "Esti szalon", season: "Üdülő 25" },
    customFields: {
      silhouette: "wrap",
      fabric_mix: "silk_blend",
      occasion_ready: "evening",
      finishing_details:
        "Kézzel eldolgozott szegély, az átlapolás szélén finom, tónusazonos gyöngydíszítéssel.",
    },
    media: [{ file: "aurora-wrap-rosewood.png" }],
    variants: [
      {
        name: "Rózsafa · M",
        sku: "AURORA-ROSE-M",
        isDefault: true,
        optionValues: { color: "Rózsafa", size: "M" },
        prices: { regular: 248, sale: 212 },
        customFields: {
          numeric_size: 6,
          length_profile: "midi",
          color_story: "Rózsafa",
        },
        media: [{ file: "aurora-wrap-rosewood.png" }],
      },
      {
        name: "Égkék · L",
        sku: "AURORA-CELESTIAL-L",
        optionValues: { color: "Égkék", size: "L" },
        prices: { regular: 248, sale: 198 },
        customFields: {
          numeric_size: 8,
          length_profile: "maxi",
          color_story: "Égszínkék",
        },
        media: [{ file: "aurora-wrap-celestial.png" }],
      },
    ],
  },
  {
    title: "Hajvágás és styling",
    handle: "signature-haircut-service",
    sku: "SERV-HAIR-60",
    description:
      "Személyre szabott hajvágás pihentető hajmosással, fejbőrmasszázzsal és befejező stylinggal. Ismétlődő látogatásokhoz tervezve a demóportálon.",
    categorySlug: "services-hairdresser",
    customFieldsetCode: "service_schedule",
    variantFieldsetCode: "service_schedule",
    unit: "hour",
    metadata: { channel: "salon", serviceType: "hairdresser" },
    customFields: {
      service_duration_minutes: 60,
      service_buffer_minutes: 15,
      service_location: "Szalon, 3-as stúdió",
      service_resources: "stylist,wash_station",
      service_remote_available: false,
    },
    media: [{ file: "hairdresser-service.png" }],
    variants: [
      {
        name: "Senior stylist · 60 perc",
        sku: "SERV-HAIR-60-SENIOR",
        isDefault: true,
        optionValues: { stylist: "Senior", duration: "60" },
        prices: { regular: 95, sale: 85 },
        customFields: {
          provider_level: "senior",
          staff_member: "Szabó Eszter",
          environment_type: "studio",
        },
        media: [{ file: "hairdresser-service.png" }],
      },
    ],
  },
  {
    title: "Regeneráló masszázs",
    handle: "restorative-massage-service",
    sku: "SERV-MASSAGE-90",
    description:
      "Teljes testmasszázs aromaterápiás olajokkal és vezetett légzőgyakorlattal. Az ár tartalmazza a frissítőket és a stúdió szolgáltatásait.",
    categorySlug: "services-massage",
    customFieldsetCode: "service_schedule",
    variantFieldsetCode: "service_schedule",
    unit: "hour",
    metadata: { channel: "wellness", serviceType: "massage" },
    customFields: {
      service_duration_minutes: 90,
      service_buffer_minutes: 20,
      service_location: "B wellnesslakosztály",
      service_resources: "therapist,treatment_room,steam_room",
      service_remote_available: false,
    },
    media: [{ file: "massage-service.png" }],
    variants: [
      {
        name: "Mesterterapeuta · 90 perc",
        sku: "SERV-MASSAGE-90-MASTER",
        isDefault: true,
        optionValues: { therapist: "Mester", duration: "90" },
        prices: { regular: 140, sale: 120 },
        customFields: {
          provider_level: "master",
          staff_member: "Kovács Bence",
          environment_type: "suite",
        },
        media: [{ file: "massage-service.png" }],
      },
    ],
  },
];

const CHANNEL_DEFINITION = {
  code: "fashion-online",
  name: "Mercato Divat Webáruház",
  description: "Közvetlen értékesítési webáruház prémium bemutató termékekkel.",
  websiteUrl: "https://demo.open-mercato.com",
  contactEmail: "store@open-mercato.com",
};

function formatMoney(value: number): string {
  return value.toFixed(2);
}

async function resolveDefaultTaxRate(
  em: EntityManager,
  scope: SeedScope,
): Promise<SalesTaxRate | null> {
  const [rate] = await em.find(
    SalesTaxRate,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      deletedAt: null,
    },
    {
      limit: 1,
      orderBy: {
        isDefault: "DESC",
        priority: "ASC",
        rate: "DESC",
        createdAt: "ASC",
      },
    },
  );
  return rate ?? null;
}

async function ensureFieldsetConfig(
  em: EntityManager,
  scope: SeedScope,
  entityId: string,
  fieldsets: typeof PRODUCT_FIELDSETS | typeof VARIANT_FIELDSETS,
): Promise<void> {
  const now = new Date();
  let config = await em.findOne(CustomFieldEntityConfig, {
    entityId,
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
  });
  if (!config) {
    config = em.create(CustomFieldEntityConfig, {
      id: randomUUID(),
      entityId,
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  }
  config.configJson = {
    fieldsets,
    singleFieldsetPerRecord: true,
  };
  config.isActive = true;
  config.updatedAt = now;
  em.persist(config);
}

async function ensureFieldsetsAndDefinitions(
  em: EntityManager,
  scope: SeedScope,
): Promise<void> {
  await ensureFieldsetConfig(
    em,
    scope,
    E.catalog.catalog_product,
    PRODUCT_FIELDSETS,
  );
  await ensureFieldsetConfig(
    em,
    scope,
    E.catalog.catalog_product_variant,
    VARIANT_FIELDSETS,
  );
  await ensureCustomFieldDefinitions(em, CUSTOM_FIELD_SETS, {
    organizationId: scope.organizationId,
    tenantId: scope.tenantId,
  });
  await em.flush();
}

async function ensureCategories(
  em: EntityManager,
  scope: SeedScope,
): Promise<Map<string, CatalogProductCategory>> {
  const map = new Map<string, CatalogProductCategory>();
  const now = new Date();

  const upsert = async (
    seed: CategorySeed,
    parent: CatalogProductCategory | null,
  ) => {
    let record = await em.findOne(CatalogProductCategory, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      slug: seed.slug,
    });
    if (!record) {
      record = em.create(CatalogProductCategory, {
        id: randomUUID(),
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        name: seed.name,
        slug: seed.slug,
        description: seed.description ?? null,
        parentId: parent ? parent.id : null,
        rootId: parent ? (parent.rootId ?? parent.id) : null,
        treePath: null,
        depth: parent ? (parent.depth ?? 0) + 1 : 0,
        ancestorIds: [],
        childIds: [],
        descendantIds: [],
        metadata: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      em.persist(record);
    } else {
      record.name = seed.name;
      record.description = seed.description ?? null;
      record.parentId = parent ? parent.id : null;
      record.isActive = true;
      record.updatedAt = now;
    }
    map.set(seed.slug, record);
    if (Array.isArray(seed.children)) {
      for (const child of seed.children) {
        await upsert(child, record);
      }
    }
  };

  for (const seed of CATEGORY_TREE) {
    await upsert(seed, null);
  }

  await em.flush();
  await rebuildCategoryHierarchyForOrganization(
    em,
    scope.organizationId,
    scope.tenantId,
  );

  return map;
}

async function ensureChannel(
  em: EntityManager,
  scope: SeedScope,
): Promise<SalesChannel> {
  const now = new Date();
  let channel = await em.findOne(SalesChannel, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    code: CHANNEL_DEFINITION.code,
    deletedAt: null,
  });
  if (!channel) {
    channel = em.create(SalesChannel, {
      id: randomUUID(),
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      code: CHANNEL_DEFINITION.code,
      name: CHANNEL_DEFINITION.name,
      description: CHANNEL_DEFINITION.description,
      websiteUrl: CHANNEL_DEFINITION.websiteUrl,
      contactEmail: CHANNEL_DEFINITION.contactEmail,
      status: "active",
      isActive: true,
      metadata: { locale: "en-US" },
      createdAt: now,
      updatedAt: now,
    });
    em.persist(channel);
    await em.flush();
  }
  return channel;
}

async function loadPriceKinds(
  em: EntityManager,
  scope: SeedScope,
): Promise<Map<string, CatalogPriceKind>> {
  const kinds = await em.find(CatalogPriceKind, {
    tenantId: scope.tenantId,
    code: { $in: ["regular", "sale"] },
    deletedAt: null,
  });
  const map = new Map<string, CatalogPriceKind>();
  for (const kind of kinds) {
    map.set(kind.code.toLowerCase(), kind);
  }
  return map;
}

export function listCatalogExampleKeys(): { productHandles: string[]; variantSkus: string[] } {
  return {
    productHandles: PRODUCT_SEEDS.map((seed) => seed.handle),
    variantSkus: PRODUCT_SEEDS.flatMap((seed) => seed.variants.map((variant) => variant.sku)),
  };
}

export async function seedCatalogExamples(
  em: EntityManager,
  container: AwilixContainer,
  scope: SeedScope,
): Promise<boolean> {
  if (!isSalesModuleAvailable(em, SalesChannel)) return false;

  await ensureFieldsetsAndDefinitions(em, scope);
  await ensureDefaultPartitions(em);

  const handles = PRODUCT_SEEDS.map((seed) => seed.handle);
  const existingProducts = await em.find(CatalogProduct, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    handle: { $in: [...handles] },
  });
  const existingByHandle = new Map(
    existingProducts.map((product) => [product.handle?.toLowerCase(), product]),
  );

  const categoryMap = await ensureCategories(em, scope);
  const channel = await ensureChannel(em, scope);
  const priceKinds = await loadPriceKinds(em, scope);
  const regularKind = priceKinds.get("regular");
  const saleKind = priceKinds.get("sale");
  const defaultTaxRate = await resolveDefaultTaxRate(em, scope);
  const defaultTaxRateId = defaultTaxRate?.id ?? null;
  const defaultTaxRateValue = defaultTaxRate?.rate ?? null;
  if (!regularKind || !saleKind) {
    throw new Error(
      "[internal] Catalog price kinds `regular` and `sale` must exist and not be deleted; run `mercato catalog seed-price-kinds` to create missing ones, or restore deleted ones.",
    );
  }

  const dataEngine = new DefaultDataEngine(em, container);
  const customFieldAssignments: Array<() => Promise<void>> = [];
  let createdAny = false;

  for (const productSeed of PRODUCT_SEEDS) {
    const existing = existingByHandle.get(productSeed.handle.toLowerCase());
    if (existing) {
      continue;
    }
    createdAny = true;
    const product = em.create(CatalogProduct, {
      id: randomUUID(),
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      title: productSeed.title,
      description: productSeed.description,
      sku: productSeed.sku ?? null,
      handle: productSeed.handle,
      productType: "configurable",
      primaryCurrencyCode: "USD",
      defaultUnit: canonicalizeUnitCode(productSeed.unit) ?? productSeed.unit,
      customFieldsetCode: productSeed.customFieldsetCode,
      metadata: productSeed.metadata ?? null,
      taxRateId: defaultTaxRateId,
      taxRate: defaultTaxRateValue,
      isConfigurable: true,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    em.persist(product);

    const category = categoryMap.get(productSeed.categorySlug);
    if (category) {
      const assignment = em.create(CatalogProductCategoryAssignment, {
        id: randomUUID(),
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        product,
        category,
        position: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      em.persist(assignment);
    }

    const offer = em.create(CatalogOffer, {
      id: randomUUID(),
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      product,
      channelId: channel.id,
      title: `${productSeed.title} · Webáruház`,
      description: "A bemutató webáruház csatornájára összeállított ajánlat.",
      metadata: { channelCode: CHANNEL_DEFINITION.code },
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    em.persist(offer);

    if (
      productSeed.customFields &&
      Object.keys(productSeed.customFields).length
    ) {
      const payload = { ...productSeed.customFields };
      customFieldAssignments.push(() =>
        dataEngine.setCustomFields({
          entityId: E.catalog.catalog_product,
          recordId: product.id,
          organizationId: scope.organizationId,
          tenantId: scope.tenantId,
          values: payload,
        }),
      );
    }

    const productMedia = await attachMediaFromExamples(
      em,
      scope,
      E.catalog.catalog_product,
      product.id,
      productSeed.media,
    );
    if (productMedia.length) {
      const hero = productMedia[0];
      product.defaultMediaId = hero.id;
      product.defaultMediaUrl = hero.imageUrl;
      offer.defaultMediaId = hero.id;
      offer.defaultMediaUrl = hero.imageUrl;
    }

    for (const variantSeed of productSeed.variants) {
      const variant = em.create(CatalogProductVariant, {
        id: randomUUID(),
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        product,
        name: variantSeed.name,
        sku: variantSeed.sku,
        isDefault: variantSeed.isDefault ?? false,
        optionValues: variantSeed.optionValues ?? null,
        customFieldsetCode: productSeed.variantFieldsetCode,
        metadata: null,
        taxRateId: defaultTaxRateId,
        taxRate: defaultTaxRateValue,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      em.persist(variant);

      const variantMedia = await attachMediaFromExamples(
        em,
        scope,
        E.catalog.catalog_product_variant,
        variant.id,
        variantSeed.media,
      );
      const regularPrice = em.create(CatalogProductPrice, {
        id: randomUUID(),
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        product,
        variant,
        offer,
        priceKind: regularKind,
        currencyCode: "USD",
        kind: regularKind.code,
        minQuantity: 1,
        taxRate: defaultTaxRateValue,
        unitPriceGross: formatMoney(variantSeed.prices.regular),
        unitPriceNet: formatMoney(variantSeed.prices.regular),
        channelId: channel.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      em.persist(regularPrice);

      if (variantSeed.prices.sale !== undefined) {
        const salePrice = em.create(CatalogProductPrice, {
          id: randomUUID(),
          organizationId: scope.organizationId,
          tenantId: scope.tenantId,
          product,
          variant,
          offer,
          priceKind: saleKind,
          currencyCode: "USD",
          kind: saleKind.code,
          minQuantity: 1,
          taxRate: defaultTaxRateValue,
          unitPriceGross: formatMoney(variantSeed.prices.sale),
          unitPriceNet: formatMoney(variantSeed.prices.sale),
          channelId: channel.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        em.persist(salePrice);
      }

      if (
        variantSeed.customFields &&
        Object.keys(variantSeed.customFields).length
      ) {
        const payload = { ...variantSeed.customFields };
        customFieldAssignments.push(() =>
          dataEngine.setCustomFields({
            entityId: E.catalog.catalog_product_variant,
            recordId: variant.id,
            organizationId: scope.organizationId,
            tenantId: scope.tenantId,
            values: payload,
          }),
        );
      }
    }
  }

  if (!createdAny) {
    return false;
  }

  await em.flush();

  for (const assign of customFieldAssignments) {
    try {
      await assign();
    } catch (err) {
      logger.warn("catalog.seed failed to set example custom field values", { err });
    }
  }

  return true;
}
