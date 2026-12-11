/**
 * Bundled TwinRent prep checklist.
 *
 * Status lives in `<project>/.jewbot/twinrent-plan.json` when the owner marks
 * a step. Step rows store ids and statuses. A staged draft stores the public
 * title, description, photo filenames, and price beside those rows. The file
 * does not store tenant contacts, platform tokens, or keystrokes. Publishing
 * is not a step this module can complete.
 */

export const PLAN_FILE_VERSION = 1;

export const TWINRENT_STEP_IDS = [
  'unit-facts',
  'listing-note',
  'owner-review',
  'title',
  'description',
  'photos',
  'price',
  'publish',
] as const;

export type TwinrentStepId = (typeof TWINRENT_STEP_IDS)[number];

/** Publish-prep items twinrent_mark can complete. Publish is not in this list. */
export const PUBLISH_PREP_IDS = ['title', 'description', 'photos', 'price'] as const;

export type PublishPrepId = (typeof PUBLISH_PREP_IDS)[number];

export interface StagedListing {
  facts: string;
  note: string;
  title: string;
  description: string;
  photos: string[];
  price: string;
  updatedAt: string;
}

export interface PublishGateRecord {
  status: 'blocked';
  autoPublish: false;
  reason: string;
}

export const PUBLISH_GATE: PublishGateRecord = {
  status: 'blocked',
  autoPublish: false,
  reason: 'The owner publishes on the rental site. This module cannot auto-publish.',
};

export const STEP_STATUSES = ['open', 'blocked', 'done'] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

export interface StepBlocker {
  kind: 'owner';
  note: string;
}

export interface TwinrentStep {
  id: TwinrentStepId;
  title: string;
  status: StepStatus;
  blocker: StepBlocker | null;
}

export interface TwinrentPlanFile {
  version: number;
  steps: TwinrentStep[];
}

const BUNDLED_STEPS: readonly TwinrentStep[] = [
  {
    id: 'unit-facts',
    title: 'Write beds, rent, and dates in your own notes. This module does not log into a rental site.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'listing-note',
    title: 'Draft the public listing note on local Ollama. Leave tenant contacts out of the facts.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'owner-review',
    title: 'Read the draft yourself. TwinRent does not publish it.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'title',
    title: 'Set the public listing title. This does not publish.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'description',
    title: 'Set the public description. This does not publish.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'photos',
    title: 'List the photo filenames. This module does not upload them.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'price',
    title: 'Set the listed price. This does not charge anyone.',
    status: 'open',
    blocker: null,
  },
  {
    id: 'publish',
    title: 'Publishing stays outside this module.',
    status: 'blocked',
    blocker: {
      kind: 'owner',
      note: 'The owner publishes on the rental site. Marking this step does not log in or post.',
    },
  },
];

export function bundledPlan(): TwinrentPlanFile {
  return {
    version: PLAN_FILE_VERSION,
    steps: BUNDLED_STEPS.map(cloneStep),
  };
}

export function cloneStep(step: TwinrentStep): TwinrentStep {
  return {
    id: step.id,
    title: step.title,
    status: step.status,
    blocker: step.blocker ? { kind: step.blocker.kind, note: step.blocker.note } : null,
  };
}

export function isTwinrentStepId(id: string): id is TwinrentStepId {
  return (TWINRENT_STEP_IDS as readonly string[]).includes(id);
}

export function isPublishPrepId(id: string): id is PublishPrepId {
  return (PUBLISH_PREP_IDS as readonly string[]).includes(id);
}
