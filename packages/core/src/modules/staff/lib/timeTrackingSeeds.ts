/**
 * Demo data for the time-tracking consulting suite.
 *
 * The module has a cold-start problem the team examples do not: a fresh tenant
 * lands on an empty portfolio, an empty board, an empty week grid and an empty
 * report list, and every screen that makes the module worth having only means
 * something once hours exist. This seed fills all four at once — four projects
 * against real customers, a populated Kanban board, ten weeks of logged time and
 * two reports, one of them closed so the lock behaviour is visible without
 * anybody having to close one first.
 *
 * Everything is derived from a fixed pseudo-random sequence rather than
 * `Math.random`, so two people demoing the same build see the same hours and the
 * same totals, and a screenshot stays true after a re-seed.
 *
 * Idempotency is a single check on the demo project codes: this is example data,
 * not reference data, so it is written once and afterwards left alone rather
 * than reconciled field by field.
 *
 * **Indexing.** Rows are written straight through the EntityManager rather than
 * through the module's commands, so none of them reach the query index. Listing
 * is unaffected — the engine reads base tables — but `$ilike` filters are
 * answered from the token index, so search returns nothing for seeded data until
 * `mercato query_index reindex` has run. The CLI command says so on success; a
 * caller invoking this function directly has to know.
 */

import type { EntityManager } from '@mikro-orm/postgresql'
import { findWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { User } from '@open-mercato/core/modules/auth/data/entities'
import { CustomerEntity } from '@open-mercato/core/modules/customers/data/entities'
import {
  StaffTeamMember,
  StaffTimeEntry,
  StaffTimeEntryTag,
  StaffTimeProject,
  StaffTimeProjectMember,
  StaffTimeReport,
  StaffTimeReportEntry,
  StaffTimeReportEvent,
  StaffTimeReportProject,
  StaffTimeTag,
  StaffTimeTask,
  StaffTimeTaskComment,
  StaffTimeTaskStatus,
  StaffTimeTaskTag,
} from '../data/entities'
import { seedProjectTaskStatuses } from './timesheets-tasks/seedProjectStatuses'
import { formatTaskReference } from './timesheets-tasks/taskReference'
import { allocateReportReference, highestReportSequenceNumber } from './timesheets-reports/reportReference'
import { entryAmount, round2, sumAmounts } from './time-tracking/cost'
import { DEFAULT_ROUNDING_SETTINGS, roundMinutes } from './time-tracking/rounding'
import type { ProjectColorKey } from './timesheets-ui/colors'

export type StaffTimeTrackingSeedScope = { tenantId: string; organizationId: string }

type ProjectSeed = {
  code: string
  name: string
  description: string
  projectType: string
  color: ProjectColorKey
  status: 'active' | 'on_hold' | 'completed'
  hourlyRate: number
  currencyCode: string
  billableByDefault: boolean
  budgetKind: 'none' | 'hours' | 'amount'
  budgetValue: number | null
  costCenter: string
  customerIndex: number
  startedDaysAgo: number
  /** Members by index into the resolved staff list, first one is the lead. */
  memberIndexes: number[]
  memberRoles: string[]
}

type TaskSeed = {
  statusSlug: string
  title: string
  description: string
  assigneeIndex: number | null
  tagSlugs: string[]
  comments?: string[]
  subtasks?: { statusSlug: string; title: string; assigneeIndex: number | null }[]
}

type TagSeed = { slug: string; label: string; color: ProjectColorKey }

const DEMO_TAGS: TagSeed[] = [
  { slug: 'client-call', label: 'Ügyfélhívás', color: 'blue' },
  { slug: 'development', label: 'Fejlesztés', color: 'indigo' },
  { slug: 'bugfix', label: 'Hibajavítás', color: 'red' },
  { slug: 'research', label: 'Kutatás', color: 'purple' },
  { slug: 'internal', label: 'Belső', color: 'slate' },
]

/**
 * Budgets are sized against the hours this file generates so the portfolio shows
 * one of each state rather than four identical red bars: Atlas and Nova sit
 * comfortably inside, Apollo runs into the 80% warning, Orbit is over. The exact
 * percentages drift a little with the weekday the seed runs on, which is fine —
 * the states do not.
 */
const DEMO_PROJECTS: ProjectSeed[] = [
  {
    code: 'APOLLO',
    name: 'Apollo — Weboldal újratervezése',
    description:
      'A nyilvános weboldal és a foglalási folyamat teljes újratervezése, három mérföldkőben, rögzített indulási dátummal.',
    projectType: 'Fix terjedelem',
    color: 'blue',
    status: 'active',
    hourlyRate: 150,
    currencyCode: 'USD',
    billableByDefault: true,
    budgetKind: 'hours',
    budgetValue: 720,
    costCenter: 'CC-100',
    customerIndex: 0,
    startedDaysAgo: 84,
    memberIndexes: [0, 1, 3],
    memberRoles: ['Projektmenedzser', 'Frontend fejlesztő', 'UX tervező'],
  },
  {
    code: 'ATLAS',
    name: 'Atlas — Adatplatform-integráció',
    description:
      'Betöltési folyamat, adattárház-modellezés és riport API az ügyfél elemzési platformjához.',
    projectType: 'Ráfordításalapú elszámolás',
    color: 'emerald',
    status: 'active',
    hourlyRate: 175,
    currencyCode: 'USD',
    billableByDefault: true,
    budgetKind: 'amount',
    budgetValue: 100000,
    costCenter: 'CC-200',
    customerIndex: 1,
    startedDaysAgo: 63,
    memberIndexes: [0, 4, 2],
    memberRoles: ['Technikai vezető', 'DevOps mérnök', 'Termékmenedzser'],
  },
  {
    code: 'ORBIT',
    name: 'Orbit — Támogatási átalánydíj',
    description:
      'Havi átalánydíjas szerződés incidenskezelésre, kisebb fejlesztésekre és egy állandó heti egyeztető hívásra.',
    projectType: 'Átalánydíj',
    color: 'orange',
    status: 'active',
    hourlyRate: 120,
    currencyCode: 'USD',
    billableByDefault: true,
    budgetKind: 'hours',
    budgetValue: 360,
    costCenter: 'CC-300',
    customerIndex: 2,
    startedDaysAgo: 70,
    memberIndexes: [4, 1],
    memberRoles: ['Támogatási vezető', 'Frontend fejlesztő'],
  },
  {
    code: 'NOVA',
    name: 'Nova — ERP-migráció előkészítése',
    description:
      'Az ERP-migráció feltáró szakasza. Szünetel, amíg az ügyfél véglegesíti a szállítói rövidlistát.',
    projectType: 'Feltárás',
    color: 'purple',
    status: 'on_hold',
    hourlyRate: 165,
    currencyCode: 'USD',
    billableByDefault: true,
    budgetKind: 'hours',
    budgetValue: 240,
    costCenter: 'CC-400',
    customerIndex: 0,
    startedDaysAgo: 49,
    memberIndexes: [2, 0],
    memberRoles: ['Termékmenedzser', 'Megoldástervező'],
  },
]

const DEMO_TASKS: Record<string, TaskSeed[]> = {
  APOLLO: [
    {
      statusSlug: 'done',
      title: 'Feltáró workshop az ügyféllel',
      description: 'Két félnapos alkalom a jelenlegi foglalási tölcsérről és a lemorzsolódási pontokról.',
      assigneeIndex: 0,
      tagSlugs: ['client-call', 'research'],
      comments: ['A felvételt és a jegyzeteket még aznap délután megosztottuk az ügyféllel.'],
    },
    {
      statusSlug: 'done',
      title: 'Információs architektúra és oldaltérkép',
      description: 'A 40 oldal összevonása 18-ra és az új navigáció egyeztetése.',
      assigneeIndex: 3,
      tagSlugs: ['research'],
    },
    {
      statusSlug: 'in-review',
      title: 'Design system és komponenskönyvtár',
      description: 'Tokenek, tipográfiai skála és az a tizenkét komponens, amelyből az új oldalak épülnek.',
      assigneeIndex: 3,
      tagSlugs: ['development'],
      comments: ['A másodlagos színpaletta arculati jóváhagyására várunk.'],
      subtasks: [
        { statusSlug: 'done', title: 'Szín- és tipográfiai tokenek', assigneeIndex: 3 },
        { statusSlug: 'in-review', title: 'Űrlap- és beviteli komponensek', assigneeIndex: 1 },
      ],
    },
    {
      statusSlug: 'in-progress',
      title: 'A foglalási folyamat újraépítése',
      description: 'A négylépéses foglalási folyamat újraépítése az új komponenskönyvtárra.',
      assigneeIndex: 1,
      tagSlugs: ['development'],
      subtasks: [
        { statusSlug: 'done', title: '1. lépés — dátum és létszám', assigneeIndex: 1 },
        { statusSlug: 'in-progress', title: '2. lépés — asztalválasztás', assigneeIndex: 1 },
        { statusSlug: 'backlog', title: '3. lépés — vendégadatok', assigneeIndex: null },
      ],
    },
    {
      statusSlug: 'in-progress',
      title: 'Elrendezés-ugrás javítása a galéria oldalon',
      description: 'A méret nélküli képek első betöltéskor elmozdítják a láblécet.',
      assigneeIndex: 1,
      tagSlugs: ['bugfix'],
    },
    {
      statusSlug: 'backlog',
      title: 'Analitika és konverziókövetés',
      description: 'Eseménytérkép az új tölcsérhez, valamint az ügyfél által hetente átnézett irányítópult.',
      assigneeIndex: 0,
      tagSlugs: ['development'],
    },
    {
      statusSlug: 'backlog',
      title: 'Tartalommigráció',
      description: 'A meglévő szövegek átemelése és átszerkesztése az új oldalsablonokba.',
      assigneeIndex: null,
      tagSlugs: [],
    },
  ],
  ATLAS: [
    {
      statusSlug: 'done',
      title: 'Forrásrendszerek felmérése',
      description: 'A hat forrásrendszer, az adatmennyiségek és a frissítési ablakok katalogizálása.',
      assigneeIndex: 0,
      tagSlugs: ['research'],
    },
    {
      statusSlug: 'in-progress',
      title: 'Betöltési folyamat',
      description: 'Inkrementális betöltés újrajátszással, az ügyfél ütemezőjén futtatva.',
      assigneeIndex: 4,
      tagSlugs: ['development'],
      comments: [
        'Az újrajátszás tetszőleges vízjeltől működik; a legnagyobb tábla kötegméretét még hangoljuk.',
      ],
      subtasks: [
        { statusSlug: 'done', title: 'Csatlakozó-keretrendszer', assigneeIndex: 4 },
        { statusSlug: 'in-progress', title: 'Inkrementális vízjelek', assigneeIndex: 4 },
      ],
    },
    {
      statusSlug: 'in-progress',
      title: 'Adattárház dimenzionális modell',
      description: 'Csillagséma a rendelésekhez, ügyfelekhez és árukezelési döntésekhez.',
      assigneeIndex: 0,
      tagSlugs: ['development'],
    },
    {
      statusSlug: 'in-review',
      title: 'Riport API szerződés',
      description: 'Az ügyfél BI rétege által olvasott végpontok, verziózva és dokumentálva.',
      assigneeIndex: 2,
      tagSlugs: ['client-call'],
    },
    {
      statusSlug: 'backlog',
      title: 'Adatminőség-figyelők',
      description: 'Frissesség-, sorszám- és null-arány-ellenőrzések riasztással az ügyfél csatornájába.',
      assigneeIndex: 4,
      tagSlugs: ['development'],
    },
    {
      statusSlug: 'backlog',
      title: 'Átadási dokumentáció',
      description: 'Üzemeltetési kézikönyv, architektúra-leírás és az ügyeleti eszkalációs útvonal.',
      assigneeIndex: null,
      tagSlugs: ['internal'],
    },
  ],
  ORBIT: [
    {
      statusSlug: 'done',
      title: 'Márciusi incidens — időtúllépések a pénztárban',
      description: 'A kapcsolatkészlet kimerült az akció miatti forgalmi csúcs alatt.',
      assigneeIndex: 4,
      tagSlugs: ['bugfix'],
      comments: ['A kiváltó okot és a készletméret módosítását írásban összefoglaltuk az ügyfélnek.'],
    },
    {
      statusSlug: 'in-progress',
      title: 'Havi függőség- és biztonsági frissítések',
      description: 'Javítási szint, CVE-áttekintés és lépcsőzetes bevezetés.',
      assigneeIndex: 4,
      tagSlugs: ['internal'],
    },
    {
      statusSlug: 'in-progress',
      title: 'Heti egyeztető hívás',
      description: 'Állandó csütörtöki hívás — teendőlista rendezése és a következő hét terve.',
      assigneeIndex: 1,
      tagSlugs: ['client-call'],
    },
    {
      statusSlug: 'backlog',
      title: 'Keresési relevancia hangolása',
      description: 'Szinonimák és súlyozás a tíz leggyakoribb kereséshez.',
      assigneeIndex: 1,
      tagSlugs: ['development'],
    },
  ],
  NOVA: [
    {
      statusSlug: 'done',
      title: 'Interjúk az érintettekkel',
      description: 'Kilenc interjú a pénzügy, a raktár és az ügyfélszolgálat munkatársaival.',
      assigneeIndex: 2,
      tagSlugs: ['client-call', 'research'],
    },
    {
      statusSlug: 'in-review',
      title: 'Folyamathiány-elemzés',
      description: 'Hol kerülik meg a jelenlegi ERP-t, és ez havonta mennyibe kerül.',
      assigneeIndex: 2,
      tagSlugs: ['research'],
      comments: ['A tervezet az ügyfélnél van; visszajelzés a szállítói rövidlista lezárása után várható.'],
    },
    {
      statusSlug: 'backlog',
      title: 'Migrációs lehetőségek és becslések',
      description: 'Három lehetőség, mindegyikhez költséggel, kockázattal és durva szállítási időablakkal.',
      assigneeIndex: 0,
      tagSlugs: [],
    },
  ],
}

const ENTRY_NOTES = [
  'Páros munka a nyitott tételeken',
  'Megvalósítás és önellenőrzés',
  'Ügyfélhívás és utókövetési jegyzetek',
  'Kódáttekintés és visszajelzési kör',
  'A bejelentett regresszió hibakeresése',
  'Finomítás és becslés a következő sprinthez',
  'Dokumentáció és átadási jegyzetek',
  'Környezeti és telepítési munkák',
  'Tervezési áttekintés a csapattal',
  'A bejelentett határeset kivizsgálása',
]

const NONBILLABLE_NOTES = [
  'Belső csapategyeztetés',
  'Tudásmegosztó alkalom',
  'Új csapattag betanítása',
]

/** Names used by `seedStaffTeamExamples`, in the order the demo projects expect them. */
const PREFERRED_MEMBER_NAMES = [
  'Kovács Péter',
  'Nagy Eszter',
  'Szabó Katalin',
  'Tóth Gábor',
  'Horváth Dániel',
]

const WEEKS_OF_HISTORY = 10

/**
 * Deterministic LCG. The demo has to produce the same hours on every machine —
 * a screenshot of the portfolio should still be true after somebody re-seeds.
 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length) % values.length]
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getTime())
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

function isWeekend(date: Date): boolean {
  const day = date.getUTCDay()
  return day === 0 || day === 6
}

function atMinutes(date: Date, minutesFromMidnight: number): Date {
  return new Date(date.getTime() + minutesFromMidnight * 60_000)
}

type ResolvedCustomer = { id: string | null; name: string }

/**
 * Customers are read softly. The projects are worth having even in a tenant that
 * never seeded the CRM examples, so a missing customer degrades to a snapshot
 * name with no id rather than skipping the project — the portfolio still renders,
 * and only the edit form asks for a customer to be picked.
 */
async function resolveCustomers(
  em: EntityManager,
  scope: StaffTimeTrackingSeedScope,
): Promise<ResolvedCustomer[]> {
  const fallback: ResolvedCustomer[] = [
    { id: null, name: 'Rézlevél Dizájn Kft.' },
    { id: null, name: 'Kikötő Analitika Zrt.' },
    { id: null, name: 'Északi Szél Kereskedelmi Kft.' },
  ]
  try {
    const entities = await findWithDecryption(
      em,
      CustomerEntity,
      { tenantId: scope.tenantId, organizationId: scope.organizationId, kind: 'company', deletedAt: null },
      { limit: 25 },
      scope,
    )
    const named = entities
      .map((entity) => ({ id: entity.id, name: (entity.displayName ?? '').trim() }))
      .filter((entity) => entity.name.length > 0)
      .sort((left, right) => left.name.localeCompare(right.name))
    if (named.length === 0) return fallback
    return fallback.map((entry, index) => named[index % named.length] ?? entry)
  } catch {
    return fallback
  }
}

async function resolveMembers(
  em: EntityManager,
  scope: StaffTimeTrackingSeedScope,
): Promise<StaffTeamMember[]> {
  const members = await findWithDecryption(
    em,
    StaffTeamMember,
    { tenantId: scope.tenantId, organizationId: scope.organizationId, isActive: true, deletedAt: null },
    { limit: 50 },
    scope,
  )
  if (members.length === 0) return []
  const byName = new Map(members.map((member) => [(member.displayName ?? '').trim(), member]))
  const preferred = PREFERRED_MEMBER_NAMES.map((name) => byName.get(name)).filter(
    (member): member is StaffTeamMember => Boolean(member),
  )
  const remaining = members.filter((member) => !preferred.includes(member))
  const ordered = [...preferred, ...remaining]
  // Every project seed indexes up to five members; a smaller team wraps around so
  // a two-person tenant still gets every project staffed.
  return ordered
}

function memberAt(members: StaffTeamMember[], index: number): StaffTeamMember {
  return members[index % members.length]
}

export async function seedStaffTimeTrackingExamples(
  em: EntityManager,
  scope: StaffTimeTrackingSeedScope,
): Promise<boolean> {
  const codes = DEMO_PROJECTS.map((project) => project.code)
  const existing = await em.find(StaffTimeProject, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    code: { $in: codes },
    deletedAt: null,
  })
  if (existing.length > 0) return false

  const members = await resolveMembers(em, scope)
  if (members.length === 0) return false

  const customers = await resolveCustomers(em, scope)
  const users = await findWithDecryption(
    em,
    User,
    { tenantId: scope.tenantId, organizationId: scope.organizationId, deletedAt: null },
    { limit: 10 },
    scope,
  )
  const actorUserId = [...users]
    .sort((left, right) => (left.email ?? '').localeCompare(right.email ?? ''))[0]?.id ?? null

  const random = createRandom(20260812)
  const now = new Date()
  const today = startOfUtcDay(now)

  const tagBySlug = new Map<string, StaffTimeTag>()
  for (const seed of DEMO_TAGS) {
    const tag = em.create(StaffTimeTag, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      slug: seed.slug,
      label: seed.label,
      color: seed.color,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    })
    em.persist(tag)
    tagBySlug.set(seed.slug, tag)
  }
  await em.flush()

  type ProjectContext = {
    seed: ProjectSeed
    project: StaffTimeProject
    statusBySlug: Map<string, StaffTimeTaskStatus>
    tasks: StaffTimeTask[]
    /** Tasks that can carry time, keyed by the staff member they are assigned to. */
    tasksByMemberId: Map<string, StaffTimeTask[]>
    memberIds: string[]
  }

  const contexts: ProjectContext[] = []

  for (const seed of DEMO_PROJECTS) {
    const customer = customers[seed.customerIndex] ?? customers[0]
    const startDate = addDays(today, -seed.startedDaysAgo)
    const project = em.create(StaffTimeProject, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      name: seed.name,
      code: seed.code,
      description: seed.description,
      projectType: seed.projectType,
      color: seed.color,
      status: seed.status,
      customerId: customer.id,
      customerSnapshot: { name: customer.name, kind: 'company' },
      ownerUserId: actorUserId,
      costCenter: seed.costCenter,
      startDate,
      hourlyRate: seed.hourlyRate.toFixed(4),
      currencyCode: seed.currencyCode,
      billableByDefault: seed.billableByDefault,
      budgetKind: seed.budgetKind,
      budgetValue: seed.budgetValue === null ? null : seed.budgetValue.toFixed(4),
      budgetWarnAtPercent: 80,
      budgetAlertedAtPercent: null,
      createdAt: startDate,
      updatedAt: now,
      deletedAt: null,
    })
    em.persist(project)
    await em.flush()

    const statuses = seedProjectTaskStatuses(
      em,
      { tenantId: scope.tenantId, organizationId: scope.organizationId, timeProjectId: project.id },
      (_key, fallback) => fallback,
    )
    await em.flush()
    const statusBySlug = new Map(statuses.map((status) => [status.slug, status]))

    const memberIds: string[] = []
    seed.memberIndexes.forEach((memberIndex, position) => {
      const member = memberAt(members, memberIndex)
      if (memberIds.includes(member.id)) return
      memberIds.push(member.id)
      em.persist(
        em.create(StaffTimeProjectMember, {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          timeProjectId: project.id,
          staffMemberId: member.id,
          role: seed.memberRoles[position] ?? 'Tanácsadó',
          status: 'active',
          // The lead and the first collaborator are pinned into the weekly grid so
          // the grid has rows the moment it opens.
          showInGrid: position < 2,
          assignedStartDate: startDate,
          assignedEndDate: null,
          createdAt: startDate,
          updatedAt: now,
          deletedAt: null,
        }),
      )
    })
    await em.flush()

    const taskSeeds = DEMO_TASKS[seed.code] ?? []
    const tasks: StaffTimeTask[] = []
    const tasksByMemberId = new Map<string, StaffTimeTask[]>()
    let sequenceNumber = 0

    const registerTask = (task: StaffTimeTask, assigneeId: string | null) => {
      tasks.push(task)
      if (!assigneeId) return
      const bucket = tasksByMemberId.get(assigneeId) ?? []
      bucket.push(task)
      tasksByMemberId.set(assigneeId, bucket)
    }

    for (const taskSeed of taskSeeds) {
      const status = statusBySlug.get(taskSeed.statusSlug) ?? statuses[0]
      const assignee =
        taskSeed.assigneeIndex === null ? null : memberAt(members, seed.memberIndexes[taskSeed.assigneeIndex] ?? taskSeed.assigneeIndex)
      sequenceNumber += 1
      const createdAt = addDays(startDate, Math.floor(random() * 10))
      const parent = em.create(StaffTimeTask, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        timeProjectId: project.id,
        parentTaskId: null,
        taskStatusId: status.id,
        sequenceNumber,
        reference: formatTaskReference(seed.code, sequenceNumber),
        title: taskSeed.title,
        description: taskSeed.description,
        assigneeStaffMemberId: assignee?.id ?? null,
        position: sequenceNumber * 1000,
        createdByUserId: actorUserId,
        closedAt: status.isDone ? addDays(today, -Math.floor(random() * 20) - 1) : null,
        createdAt,
        updatedAt: now,
        deletedAt: null,
      })
      em.persist(parent)
      await em.flush()
      registerTask(parent, assignee?.id ?? null)

      for (const slug of taskSeed.tagSlugs) {
        const tag = tagBySlug.get(slug)
        if (!tag) continue
        em.persist(
          em.create(StaffTimeTaskTag, {
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            tagId: tag.id,
            taskId: parent.id,
            createdAt: now,
          }),
        )
      }

      for (const body of taskSeed.comments ?? []) {
        em.persist(
          em.create(StaffTimeTaskComment, {
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            taskId: parent.id,
            body,
            authorUserId: actorUserId,
            createdAt: addDays(createdAt, 2),
            updatedAt: addDays(createdAt, 2),
            deletedAt: null,
          }),
        )
      }

      for (const subtaskSeed of taskSeed.subtasks ?? []) {
        const subtaskStatus = statusBySlug.get(subtaskSeed.statusSlug) ?? statuses[0]
        const subtaskAssignee =
          subtaskSeed.assigneeIndex === null
            ? null
            : memberAt(members, seed.memberIndexes[subtaskSeed.assigneeIndex] ?? subtaskSeed.assigneeIndex)
        sequenceNumber += 1
        const subtask = em.create(StaffTimeTask, {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          timeProjectId: project.id,
          parentTaskId: parent.id,
          taskStatusId: subtaskStatus.id,
          sequenceNumber,
          reference: formatTaskReference(seed.code, sequenceNumber),
          title: subtaskSeed.title,
          description: null,
          assigneeStaffMemberId: subtaskAssignee?.id ?? null,
          position: sequenceNumber * 1000,
          createdByUserId: actorUserId,
          closedAt: subtaskStatus.isDone ? addDays(today, -Math.floor(random() * 15) - 1) : null,
          createdAt: addDays(createdAt, 1),
          updatedAt: now,
          deletedAt: null,
        })
        em.persist(subtask)
        await em.flush()
        registerTask(subtask, subtaskAssignee?.id ?? null)
      }
      await em.flush()
    }

    contexts.push({ seed, project, statusBySlug, tasks, tasksByMemberId, memberIds })
  }

  // --- Logged time -------------------------------------------------------
  //
  // Ten weeks of weekdays. Each member works the projects they are assigned to,
  // chaining entries from 09:00 so a day never overlaps itself — the same
  // invariant the entry command enforces on the write path.

  // A paused project stopped accruing time when it was paused, but it did accrue
  // some before — a project on hold with no history at all reads as a data bug.
  const pausedAfter = addDays(today, -21)

  const projectsByMemberId = new Map<string, ProjectContext[]>()
  for (const context of contexts) {
    for (const memberId of context.memberIds) {
      const bucket = projectsByMemberId.get(memberId) ?? []
      bucket.push(context)
      projectsByMemberId.set(memberId, bucket)
    }
  }

  const entriesByProjectId = new Map<string, StaffTimeEntry[]>()
  const firstDay = addDays(today, -(WEEKS_OF_HISTORY * 7) + 1)

  for (let offset = 0; offset < WEEKS_OF_HISTORY * 7; offset += 1) {
    const day = addDays(firstDay, offset)
    if (isWeekend(day)) continue

    for (const [memberId, memberProjects] of projectsByMemberId) {
      // Not everybody logs every day — a demo with a perfect grid reads as fake
      // and hides the "missing time" states the week view is built to show.
      if (random() < 0.12) continue

      // Only projects that had actually started, and had not been paused, on this
      // day. Filtering up front keeps the day's total intact: picking first and
      // discarding after would quietly turn a full day into a half one.
      const eligible = memberProjects.filter((context) => {
        if (day < startOfUtcDay(context.project.startDate ?? day)) return false
        return !(context.seed.status === 'on_hold' && day > pausedAfter)
      })
      if (eligible.length === 0) continue

      // A worked day, then split across projects — 6.5 to 9 hours against the
      // 8-hour default target, so the week view shows over, under and on target.
      let remainingMinutes = (13 + Math.floor(random() * 6)) * 30
      const entryCount = random() < 0.5 ? 2 : 3
      let cursorMinutes = 9 * 60 + Math.floor(random() * 4) * 15

      for (let index = 0; index < entryCount; index += 1) {
        const context = eligible[Math.floor(random() * eligible.length) % eligible.length]

        const candidates = context.tasksByMemberId.get(memberId) ?? context.tasks
        const task = candidates.length > 0 ? pick(random, candidates) : null

        const isLast = index === entryCount - 1
        const share = Math.round(remainingMinutes / (entryCount - index) / 30) * 30
        const durationMinutes = Math.max(30, isLast ? remainingMinutes : share)
        remainingMinutes -= durationMinutes
        const isBillable = random() > 0.14
        const startedAt = atMinutes(day, cursorMinutes)
        const endedAt = atMinutes(day, cursorMinutes + durationMinutes)
        // A short break before the next block, so a day reads like a day.
        cursorMinutes += durationMinutes + 15 + Math.floor(random() * 3) * 15

        const entry = em.create(StaffTimeEntry, {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          staffMemberId: memberId,
          date: day,
          durationMinutes,
          startedAt,
          endedAt,
          notes: isBillable ? pick(random, ENTRY_NOTES) : pick(random, NONBILLABLE_NOTES),
          timeProjectId: context.project.id,
          taskId: task?.id ?? null,
          customerId: context.project.customerId ?? null,
          dealId: null,
          orderId: null,
          isBillable,
          roundedMinutes: roundMinutes(durationMinutes, DEFAULT_ROUNDING_SETTINGS),
          rateOverrideAmount: null,
          rateCurrencyCode: context.project.currencyCode ?? null,
          lockedReportId: null,
          lockedAt: null,
          source: random() < 0.25 ? 'timer' : 'manual',
          createdAt: endedAt,
          updatedAt: endedAt,
          deletedAt: null,
        })
        em.persist(entry)

        const bucket = entriesByProjectId.get(context.project.id) ?? []
        bucket.push(entry)
        entriesByProjectId.set(context.project.id, bucket)

        if (random() < 0.35) {
          const tag = pick(random, DEMO_TAGS)
          const tagRow = tagBySlug.get(tag.slug)
          if (tagRow) {
            await em.flush()
            em.persist(
              em.create(StaffTimeEntryTag, {
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                tagId: tagRow.id,
                timeEntryId: entry.id,
                createdAt: endedAt,
              }),
            )
          }
        }
      }
    }
    await em.flush()
  }
  await em.flush()

  await seedDemoReports({ em, scope, contexts, entriesByProjectId, actorUserId, today, now })

  return true
}

type ReportSeedArgs = {
  em: EntityManager
  scope: StaffTimeTrackingSeedScope
  contexts: {
    seed: ProjectSeed
    project: StaffTimeProject
  }[]
  entriesByProjectId: Map<string, StaffTimeEntry[]>
  actorUserId: string | null
  today: Date
  now: Date
}

/**
 * Two reports: last month closed, this month still a draft.
 *
 * The closed one is written frozen — the same per-entry values
 * `staff.timesheets.reports.close` would have computed — and locks the entries it
 * covers. That is the state worth demoing: a report list with a locked period in
 * it shows why the lock exists, and the entries it froze render read-only in the
 * week grid without anybody having to close a report first.
 */
async function seedDemoReports(args: ReportSeedArgs): Promise<void> {
  const { em, scope, contexts, entriesByProjectId, actorUserId, today, now } = args

  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
  const previousMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const previousMonthEnd = addDays(monthStart, -1)

  const existingReferences = await em.find(
    StaffTimeReport,
    { tenantId: scope.tenantId, organizationId: scope.organizationId },
    { fields: ['reference'] },
  )
  const year = today.getUTCFullYear()
  let sequence = highestReportSequenceNumber(
    existingReferences.map((report) => report.reference),
    year,
  )

  const byCustomer = new Map<string, typeof contexts>()
  for (const context of contexts) {
    const customerId = context.project.customerId
    if (!customerId) continue
    const bucket = byCustomer.get(customerId) ?? []
    bucket.push(context)
    byCustomer.set(customerId, bucket)
  }
  if (byCustomer.size === 0) return

  const customerGroups = [...byCustomer.entries()]

  const createReport = async (
    group: (typeof customerGroups)[number],
    options: {
      title: string
      periodFrom: Date
      periodTo: Date
      close: boolean
    },
  ): Promise<void> => {
    const [customerId, groupContexts] = group
    const first = groupContexts[0]
    sequence += 1
    const { reference } = allocateReportReference(year, sequence - 1)
    const currencyCode = first.project.currencyCode ?? 'USD'

    const report = em.create(StaffTimeReport, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      customerId,
      customerSnapshot: first.project.customerSnapshot ?? null,
      reference,
      title: options.title,
      periodKind: 'month',
      periodFrom: options.periodFrom,
      periodTo: options.periodTo,
      currencyCode,
      grouping: 'project_task',
      nonbillableMode: 'separate',
      includeAlreadyReported: false,
      showRates: true,
      roundingUnitMinutes: DEFAULT_ROUNDING_SETTINGS.unitMinutes,
      roundingDirection: DEFAULT_ROUNDING_SETTINGS.direction,
      status: 'draft',
      totalBillableMinutes: null,
      totalNonbillableMinutes: null,
      totalAmount: null,
      closedAt: null,
      closedByUserId: null,
      createdByUserId: actorUserId,
      createdAt: options.periodTo,
      updatedAt: now,
      deletedAt: null,
    })
    em.persist(report)
    await em.flush()

    for (const context of groupContexts) {
      em.persist(
        em.create(StaffTimeReportProject, {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          reportId: report.id,
          timeProjectId: context.project.id,
          createdAt: now,
        }),
      )
    }
    await em.flush()

    if (!options.close) return

    const included = groupContexts.flatMap((context) => {
      const rate = Number(context.project.hourlyRate ?? 0)
      return (entriesByProjectId.get(context.project.id) ?? [])
        .filter((entry) => entry.date >= options.periodFrom && entry.date <= options.periodTo)
        .map((entry) => ({ entry, rate }))
    })
    if (included.length === 0) return

    const closedAt = addDays(options.periodTo, 2)
    const amounts: (number | null)[] = []
    let billableMinutes = 0
    let nonbillableMinutes = 0

    for (const { entry, rate } of included) {
      const minutes = entry.roundedMinutes ?? entry.durationMinutes
      const amount = entryAmount(
        { isBillable: entry.isBillable, roundedMinutes: minutes, rateOverrideAmount: null },
        { hourlyRate: rate },
      )
      amounts.push(amount)
      if (entry.isBillable) billableMinutes += minutes
      else nonbillableMinutes += minutes

      em.persist(
        em.create(StaffTimeReportEntry, {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          reportId: report.id,
          timeEntryId: entry.id,
          frozenRawMinutes: entry.durationMinutes,
          frozenRoundedMinutes: minutes,
          frozenRateAmount: entry.isBillable ? String(round2(rate)) : null,
          frozenCurrencyCode: currencyCode,
          frozenAmount: amount === null ? null : amount.toFixed(2),
          frozenIsBillable: entry.isBillable,
          createdAt: closedAt,
        }),
      )

      entry.lockedReportId = report.id
      entry.lockedAt = closedAt
      entry.updatedAt = closedAt
    }

    const totalAmount = sumAmounts(amounts)
    report.status = 'closed'
    report.closedAt = closedAt
    report.closedByUserId = actorUserId
    report.totalBillableMinutes = billableMinutes
    report.totalNonbillableMinutes = nonbillableMinutes
    report.totalAmount = totalAmount.toFixed(2)
    report.updatedAt = closedAt

    em.persist(
      em.create(StaffTimeReportEvent, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        reportId: report.id,
        eventType: 'closed',
        reason: null,
        actorUserId,
        metadata: {
          frozenEntryCount: included.length,
          lockedEntryCount: included.length,
          totalAmount,
          currencyCode,
          roundingUnitMinutes: DEFAULT_ROUNDING_SETTINGS.unitMinutes,
          roundingDirection: DEFAULT_ROUNDING_SETTINGS.direction,
        },
        createdAt: closedAt,
      }),
    )
    await em.flush()
  }

  const monthLabel = (date: Date) =>
    `${date.toLocaleString('hu-HU', { month: 'long', timeZone: 'UTC' })} ${date.getUTCFullYear()}`

  await createReport(customerGroups[0], {
    title: `${monthLabel(previousMonthStart)} — ráfordításalapú elszámolás`,
    periodFrom: previousMonthStart,
    periodTo: previousMonthEnd,
    close: true,
  })

  const draftGroup = customerGroups[1] ?? customerGroups[0]
  await createReport(draftGroup, {
    title: `${monthLabel(monthStart)} — folyamatban lévő munka`,
    periodFrom: monthStart,
    periodTo: today,
    close: false,
  })
}
