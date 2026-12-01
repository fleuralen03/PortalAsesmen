import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const draftPath = path.resolve(process.cwd(), 'DRAFT_firestore.rules');
const activeRulesFile = fs.existsSync(rulesPath) ? rulesPath : draftPath;
const rulesSource = fs.readFileSync(activeRulesFile, 'utf8');

// Verify all Dirty Dozen & Eight Pillars guards are enforced in the rules text
function assertRulePattern(pattern: RegExp, description: string) {
  assert.ok(pattern.test(rulesSource), `Security Rule Invariant Failed: ${description}`);
}

export function verifyDirtyDozenSecurityInvariants() {
  // Pillar 4.1: Global Safety Net default-deny catch-all
  assertRulePattern(
    /match \/\{document=\*\*\}[\s\S]*?allow read, write:\s*if false;/,
    'Default-deny catch-all rule must be present'
  );

  // Dirty Dozen #1: Shadow Update / Ghost Fields (keys().hasOnly + affectedKeys().hasOnly)
  assertRulePattern(/\.keys\(\)\.hasOnly\(/, 'hasOnly key allowlist required on entities');
  assertRulePattern(/\.affectedKeys\(\)\.hasOnly\(/, 'affectedKeys().hasOnly required on updates');

  // Dirty Dozen #2: Email Spoofing (email_verified == true)
  assertRulePattern(
    /request\.auth\.token\.email_verified\s*==\s*true/,
    'Verified email guard required against spoofing'
  );
  assertRulePattern(
    /request\.auth\.token\.email\s*==\s*'avaelisabeth20@gmail\.com'/,
    'Bootstrapped admin email check required'
  );

  // Dirty Dozen #3 & #4: Admin-only PII & Answer Keys
  assertRulePattern(
    /match \/participants\/\{participantId\}[\s\S]*?allow get:\s*if[^;]*isAdmin\(\)/,
    'Participants PII must be restricted to isAdmin()'
  );
  assertRulePattern(
    /match \/questions\/\{questionId\}[\s\S]*?allow get:\s*if[^;]*isAdmin\(\)/,
    'Full questions with correctAnswer must be restricted to isAdmin()'
  );

  // Dirty Dozen #5: Zero-trust credential lookup must forbid list queries
  assertRulePattern(
    /match \/participant_access\/\{credHash\}[\s\S]*?allow list:\s*if false;/,
    'participant_access must disable list queries'
  );

  // Dirty Dozen #6: Query Trust List checks (no blanket list)
  assertRulePattern(
    /match \/quizzes\/\{quizId\}[\s\S]*?allow list:[^;]*resource\.data\.isActive\s*==\s*true/,
    'quizzes list query must filter on resource.data.isActive == true'
  );
  assertRulePattern(
    /match \/questions_public\/\{questionId\}[\s\S]*?allow list:[^;]*resource\.data\.isActiveQuiz\s*==\s*true/,
    'questions_public list query must filter on resource.data.isActiveQuiz == true'
  );

  // Dirty Dozen #7 & #8: Attempt list Admin-only & credHash binding on create
  assertRulePattern(
    /match \/attempts\/\{attemptId\}[\s\S]*?allow list:\s*if isAdmin\(\);/,
    'attempts list must be restricted to isAdmin()'
  );
  assertRulePattern(
    /match \/attempts\/\{attemptId\}[\s\S]*?participant_access\/\$\(incoming\(\)\.credHash\)/,
    'attempts create must bind to active participant_access credHash'
  );

  // Dirty Dozen #9 & #10: Terminal state locking & monotonic level progression
  assertRulePattern(
    /existing\(\)\.status\s*==\s*'in_progress'/,
    'Terminal state lock must forbid non-admin updates after completed/stopped_at_level'
  );
  assertRulePattern(
    /incoming\(\)\.currentLevel\s*>=\s*existing\(\)\.currentLevel[\s\S]*?incoming\(\)\.currentLevel\s*<=\s*existing\(\)\.currentLevel\s*\+\s*1/,
    'Level transitions must prevent skipping levels'
  );

  // Dirty Dozen #11: ID poisoning & string size bounds
  assertRulePattern(
    /function isValidId\(id\)[\s\S]*?id\.size\(\)\s*<=\s*128[\s\S]*?id\.matches/,
    'isValidId must enforce length and character allowlist'
  );

  // Dirty Dozen #12: Temporal integrity & strict validation wrapper on update
  assertRulePattern(/incoming\(\)\.updatedAt\s*==\s*request\.time/, 'Server timestamp required on update');
  assertRulePattern(
    /match \/attempts\/\{attemptId\}[\s\S]*?allow update:\s*if\s*isValidId\(attemptId\)\s*&&\s*isValidAttempt\(incoming\(\)\)/,
    'attempts allow update must begin with validation helper'
  );

  // Decimal support for question points and attempt totalScore
  assertRulePattern(
    /data\.points\s+is\s+number\s*&&\s*data\.points\s*>\s*0\s*&&\s*data\.points\s*<=\s*1000/,
    'Question points must support positive decimal numbers up to 1000'
  );
  assertRulePattern(
    /data\.totalScore\s+is\s+number\s*&&\s*data\.totalScore\s*>=\s*0\s*&&\s*data\.totalScore\s*<=\s*100000/,
    'Attempt totalScore must support non-negative decimal numbers'
  );

  // Scheduled access window enforcement using server request.time
  assertRulePattern(
    /function isQuizWithinAccessWindow\(quizData\)[\s\S]*?request\.time\s*>=\s*quizData\.accessStartAt[\s\S]*?request\.time\s*<=\s*quizData\.accessEndAt/,
    'Quiz access window must enforce accessStartAt and accessEndAt against server request.time'
  );
  assertRulePattern(
    /data\.accessEndAt\s*>\s*data\.accessStartAt/,
    'Quiz validation must ensure accessEndAt is after accessStartAt when both are set'
  );
}

verifyDirtyDozenSecurityInvariants();
