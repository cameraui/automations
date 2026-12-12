import chalk from 'chalk';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zod from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const BLUEPRINTS_DIR = resolve(ROOT, 'blueprints');

type Category =
  | 'notification'
  | 'recording'
  | 'presence'
  | 'detection'
  | 'schedule'
  | 'webhook'
  | 'mqtt'
  | 'scene'
  | 'utility'
  | 'other';

type InputType =
  | 'camera'
  | 'plugin'
  | 'sensor'
  | 'notification-targets'
  | 'system-target'
  | 'text';

interface BlueprintInput {
  key: string;
  type: InputType;
  label?: string;
  interface?: string;
  sensorTypes?: string[];
  multiple?: boolean;
  placeholder?: string;
  default?: string;
}

interface RequiredInput {
  type: InputType;
  count?: number;
}

interface CatalogEntry {
  title: string;
  description?: string;
  category: Category;
  author: string;
  featured: boolean;
  tags: string[];
  requiredPlugins: string[];
  requiredInputs: RequiredInput[];
  minVersion?: string;
  blueprint: string;
}

// copy of importBlueprintSchema in camera.ui server/src/api/schemas/automations.schema.ts, keep in sync
const VALID_NODE_TYPES = [
  'trigger-detection',
  'trigger-sensor',
  'trigger-schedule',
  'trigger-webhook',
  'trigger-system',
  'trigger-manual',
  'trigger-geofence',
  'trigger-mqtt',
  'trigger-sun',
  'condition-ifelse',
  'condition-switch',
  'condition-sensorstate',
  'condition-time',
  'condition-wait',
  'condition-cooldown',
  'action-snapshot',
  'action-sensor',
  'action-notification',
  'action-notification-control',
  'action-http',
  'action-mqtt',
  'action-delay',
  'action-variable',
  'action-plugin',
  'action-camera-control',
  'action-image-input',
  'action-output',
  'action-assistant',
  'action-automation',
] as const;

const automationNodeSchema = zod.object({
  id: zod.string().min(1, 'ID is required'),
  type: zod.enum(VALID_NODE_TYPES),
  position: zod.object({ x: zod.number(), y: zod.number() }),
  data: zod.record(zod.string(), zod.unknown()),
});

const automationEdgeSchema = zod.object({
  id: zod.string().min(1, 'ID is required'),
  source: zod.string().min(1, 'Source is required'),
  target: zod.string().min(1, 'Target is required'),
  sourceHandle: zod.string().optional(),
  targetHandle: zod.string().optional(),
});

function validateEdgeRefs(
  nodes: { id: string }[],
  edges: { source: string; target: string }[],
): boolean {
  const nodeIds = new Set(nodes.map((n) => n.id));
  return edges.every((e) => nodeIds.has(e.source) && nodeIds.has(e.target));
}

const importBlueprintSchema = zod
  .object({
    version: zod.union([zod.literal(1), zod.literal(2)]),
    name: zod
      .string()
      .trim()
      .min(1, 'Name is required')
      .max(200, 'Name cannot be more than 200 characters'),
    description: zod.string().trim().optional(),
    nodes: zod
      .array(automationNodeSchema)
      .min(1, 'Blueprint must contain at least one node'),
    edges: zod.array(automationEdgeSchema),
    suppressDuplicates: zod.boolean().optional(),
    singleExecution: zod.boolean().optional(),
    restartOnTrigger: zod.boolean().optional(),
  })
  .refine((data) => validateEdgeRefs(data.nodes, data.edges), {
    message: 'Edges reference non-existent nodes',
  });

const CURATED: Record<
  string,
  { category: Category; featured: boolean; tags: string[]; author?: string }
> = {
  'front-door-person-alert': {
    category: 'detection',
    featured: true,
    tags: ['detection', 'doorbell', 'person'],
  },
  'motion-night-snapshot-notify': {
    category: 'notification',
    featured: false,
    tags: ['motion', 'night', 'snapshot'],
  },
  'person-detected-notifier-plugin': {
    category: 'notification',
    featured: false,
    tags: ['detection', 'person', 'plugin'],
  },
  'webhook-doorbell': {
    category: 'webhook',
    featured: true,
    tags: ['doorbell', 'webhook', 'virtual-sensor'],
  },
  'doorbell-ring-notify': {
    category: 'notification',
    featured: false,
    tags: ['doorbell', 'sensor', 'notification'],
  },
  'mqtt-doorbell': {
    category: 'mqtt',
    featured: true,
    tags: ['doorbell', 'mqtt', 'virtual-sensor'],
  },
  'door-left-open': {
    category: 'notification',
    featured: true,
    tags: ['contact', 'sensor', 'notification'],
  },
  'doorbell-unanswered': {
    category: 'notification',
    featured: false,
    tags: ['doorbell', 'contact', 'notification'],
  },
  'night-person-alert': {
    category: 'detection',
    featured: true,
    tags: ['detection', 'person', 'night', 'snapshot'],
  },
  'light-at-sunset': {
    category: 'schedule',
    featured: false,
    tags: ['light', 'sun', 'sensor'],
  },
  'daily-visitor-count': {
    category: 'presence',
    featured: false,
    tags: ['detection', 'person', 'counter'],
  },
};

const NODE_MIN_VERSION: Record<string, string> = {
  'action-assistant': '2.6.4',
  'trigger-sun': '2.6.5',
  'condition-wait': '2.6.5',
  'condition-cooldown': '2.6.5',
  'action-automation': '2.6.5',
};

const FIELD_MIN_VERSION: Array<{
  type: string;
  version: string;
  uses: (data: Record<string, unknown>) => boolean;
}> = [
  {
    type: 'trigger-sensor',
    version: '2.6.5',
    uses: (data) => Boolean(data.value || data.forMs || data.throttleMs),
  },
  {
    type: 'condition-time',
    version: '2.6.5',
    uses: (data) => Boolean(data.startSun || data.endSun),
  },
  {
    type: 'action-variable',
    version: '2.6.5',
    uses: (data) =>
      Boolean(
        data.ttlMs ||
        data.operator === 'clear' ||
        (data.scope && data.scope !== 'run'),
      ),
  },
];

const DEFAULT_CURATED = {
  category: 'other' as Category,
  featured: false,
  tags: [] as string[],
  author: 'camera.ui',
};

interface Blueprint {
  version: 1 | 2;
  name: string;
  description?: string;
  inputs?: BlueprintInput[];
  nodes: Array<{ type: string; data: Record<string, unknown> }>;
  edges: unknown[];
}

function discoverBlueprints(): string[] {
  return readdirSync(BLUEPRINTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.blueprint.json'))
    .map((entry) => entry.name)
    .sort();
}

function idFromFile(file: string): string {
  return basename(file, '.blueprint.json');
}

function deriveRequiredPlugins(bp: Blueprint): string[] {
  const interfaces = new Set<string>();
  for (const input of bp.inputs ?? []) {
    if (input.type === 'plugin' && input.interface)
      interfaces.add(input.interface);
  }
  for (const node of bp.nodes) {
    if (
      node.type === 'action-plugin' &&
      typeof node.data.pluginInterface === 'string' &&
      node.data.pluginInterface
    ) {
      interfaces.add(node.data.pluginInterface);
    }
  }
  return [...interfaces].sort();
}

function deriveRequiredInputs(bp: Blueprint): RequiredInput[] {
  const counts = new Map<InputType, number>();
  for (const input of bp.inputs ?? []) {
    // plugin inputs go to requiredPlugins, text inputs are prefilled values that break clients without the text type
    if (input.type === 'plugin' || input.type === 'text') continue;
    counts.set(input.type, (counts.get(input.type) ?? 0) + 1);
  }

  const order: InputType[] = [
    'camera',
    'sensor',
    'system-target',
    'notification-targets',
  ];
  const result: RequiredInput[] = [];
  for (const type of order) {
    const count = counts.get(type);
    if (!count) continue;
    // notification targets count as one need
    result.push(type === 'notification-targets' ? { type } : { type, count });
  }
  return result;
}

function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function deriveMinVersion(bp: Blueprint): string | undefined {
  const versions = bp.version === 2 ? ['2.6.4'] : [];
  for (const node of bp.nodes) {
    const nodeVersion = NODE_MIN_VERSION[node.type];
    if (nodeVersion) versions.push(nodeVersion);
    for (const field of FIELD_MIN_VERSION) {
      if (field.type === node.type && field.uses(node.data))
        versions.push(field.version);
    }
  }
  return versions.sort(compareVersions).pop();
}

function buildEntry(file: string, bp: Blueprint): CatalogEntry {
  const minVersion = deriveMinVersion(bp);
  const id = idFromFile(file);
  const curated = CURATED[id] ?? DEFAULT_CURATED;

  return {
    title: bp.name,
    ...(bp.description ? { description: bp.description } : {}),
    category: curated.category,
    author: ('author' in curated && curated.author) || DEFAULT_CURATED.author,
    featured: curated.featured,
    tags: curated.tags,
    requiredPlugins: deriveRequiredPlugins(bp),
    requiredInputs: deriveRequiredInputs(bp),
    ...(minVersion ? { minVersion } : {}),
    blueprint: `blueprints/${file}`,
  };
}

function main(): void {
  const files = discoverBlueprints();
  if (!files.length) {
    console.error(
      '\r\n',
      chalk.bgRed.bold(' ERROR '),
      chalk.red('No *.blueprint.json files found in blueprints/.'),
    );
    process.exit(1);
  }

  const catalog: Record<string, CatalogEntry> = {};
  for (const file of files) {
    const raw = JSON.parse(
      readFileSync(resolve(BLUEPRINTS_DIR, file), 'utf-8'),
    );

    const parsed = importBlueprintSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(
        '\r\n',
        chalk.bgRed.bold(' INVALID '),
        chalk.red(`${file} does not satisfy importBlueprintSchema:`),
      );
      for (const issue of parsed.error.issues) {
        console.error(
          '   ',
          chalk.red(`• ${issue.path.join('.') || '(root)'}: ${issue.message}`),
        );
      }
      process.exit(1);
    }

    catalog[idFromFile(file)] = buildEntry(file, raw as Blueprint);
    console.log(
      `  ${chalk.green('✓')} ${chalk.bold(file)} ${chalk.gray('valid')}`,
    );
  }

  const sorted: Record<string, CatalogEntry> = {};
  for (const id of Object.keys(catalog).sort()) {
    sorted[id] = catalog[id];
  }

  // servers up to 2.6.4 read catalog.json and cannot skip blueprints they do not understand
  const everyServer = Object.fromEntries(
    Object.entries(sorted).filter(([, entry]) => !entry.minVersion),
  );
  writeFileSync(
    resolve(ROOT, 'catalog.json'),
    JSON.stringify(everyServer, null, 2) + '\n',
  );
  writeFileSync(
    resolve(ROOT, 'store.json'),
    JSON.stringify(sorted, null, 2) + '\n',
  );

  console.log(
    chalk.cyan(
      `\r\nWrote ${chalk.bold(String(Object.keys(sorted).length))} blueprints to store.json, ${Object.keys(everyServer).length} of them to catalog.json\r\n`,
    ),
  );
  for (const id of Object.keys(sorted)) {
    const { category, featured, minVersion } = sorted[id];
    console.log(
      `  ${featured ? chalk.yellow('★') : ' '} ${chalk.bold(id)} ${chalk.gray('->')} ${category}${minVersion ? chalk.gray(` (camera.ui ${minVersion}+)`) : ''}`,
    );
  }
  console.log(
    '\r\n',
    chalk.bgGreen(' SUCCESS '),
    chalk.green('catalog.json and store.json written'),
  );
}

main();
