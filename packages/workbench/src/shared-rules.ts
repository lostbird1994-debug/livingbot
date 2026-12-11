/**
 * The turn's shared-rules section is built where the preference is defined, so the preview panel
 * renders exactly the text a turn receives instead of keeping a second copy of the same format.
 */
export {
  readSpaceRules,
  SPACE_RULES_MAX_LENGTH,
  SPACE_RULES_PREFERENCE,
  sharedRulesSection,
  spaceRulesSection,
  withSpaceRules,
} from "../../contracts/src/shared-rules.ts";
