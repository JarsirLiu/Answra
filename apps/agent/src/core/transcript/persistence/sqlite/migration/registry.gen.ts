/** 由 `pnpm db:generate` 生成；请勿手工编辑。 */

import { migration as migration0 } from "./migrations/20261121120000_add_session_turns";
import { migration as migration1 } from "./migrations/20261122120000_add_session_events";
import { migration as migration2 } from "./migrations/20261122130000_session_turn_projection";
import { migration as migration3 } from "./migrations/20261123120000_session_items";
import { migration as migration4 } from "./migrations/20261123130000_drop_legacy_session_tables";
import { migration as migration5 } from "./migrations/20261129120000_interview_session_mode";
import { migration as migration6 } from "./migrations/20261203120000_session_inbox";
import { migration as migration7 } from "./migrations/20261208120000_session_items_compaction";
import type { Migration } from "./types";

export const MIGRATIONS: readonly Migration[] = [
  migration0,
  migration1,
  migration2,
  migration3,
  migration4,
  migration5,
  migration6,
  migration7,
];
