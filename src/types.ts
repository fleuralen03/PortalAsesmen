export interface LevelConfig {
  level: number;
  title: string;
  durationMinutes?: number;
  minPassingScore: number;
}

export type QuestionType =
  | 'single_choice'
  | 'multiple_choice'
  | 'true_false_statements'
  | 'matching';

export interface QuizOptions {
  A?: string;
  B?: string;
  C?: string;
  D?: string;
  E?: string;
  statements?: string[];
  leftItems?: string[];
  rightOptions?: Record<string, string>;
}

export interface QuestionPublic {
  id: string;
  quizId: string;
  level: number;
  questionType: QuestionType;
  questionText: string;
  questionTextAfter?: string | null;
  imageUrl?: string | null;
  options: QuizOptions;
  points: number;
  sortOrder: number;
}

export interface QuestionFull extends QuestionPublic {
  correctAnswer: string;
}

export type AssessmentMode = 'level' | 'exam';

export interface QuizSummary {
  id: string;
  title: string;
  description: string;
  assessmentMode: AssessmentMode;
  totalLevels: number;
  globalDurationMinutes: number;
  maxViolations?: number;
  levelConfigs: LevelConfig[];
  isActive: boolean;
  accessStartAt?: string | null;
  accessEndAt?: string | null;
  createdAt: string;
  questionCounts?: Record<number, number>;
  participantCount?: number;
}

export type AttemptStatus = 'in_progress' | 'completed' | 'stopped_at_level';

export interface QuizAttemptState {
  currentLevel: number;
  status: AttemptStatus;
  levelScores: Record<string, number>;
  levelRetries: Record<string, number>;
  totalScore: number | null;
  violations: number;
  lastViolationReason?: string | null;
  levelStartedAt: string;
  remainingSeconds: number;
  quizStarted?: boolean;
  shuffleSeed?: string;
}

export type WorkMode = 'individual' | 'group';

export interface IdentityMember {
  name: string;
  absen: number;
}

export interface StudentIdentity {
  workMode: WorkMode;
  studentClass: string;
  members: IdentityMember[];
  submitted: boolean;
}

export interface QuizStateResponse {
  loginId: string;
  participantName: string;
  quizId: string;
  quizTitle: string;
  quizDescription?: string;
  assessmentMode: AssessmentMode;
  totalLevels: number;
  globalDurationMinutes: number;
  maxViolations?: number;
  accessStartAt?: string | null;
  accessEndAt?: string | null;
  totalQuestions?: number;
  levelQuestionCounts?: Record<string, number>;
  levelConfigs?: LevelConfig[];
  levelConfig: LevelConfig | null;
  identity: StudentIdentity;
  attempt: QuizAttemptState;
  questions: QuestionPublic[];
  questionsByLevel?: Record<string, QuestionPublic[]>;
  levelShuffleSeeds?: Record<string, string>;
  draftAnswers?: Record<string, string>;
  allLevelAnswers?: Record<string, Record<string, string>>;
}

export interface SubmitLevelResponse {
  status: AttemptStatus;
  assessmentMode?: AssessmentMode;
  levelScore: number | null;
  passed: boolean;
  retrySameLevel?: boolean;
  levelRetries?: Record<string, number>;
  nextLevel?: number;
  totalScore: number | null;
  minPassingScore: number;
}

export interface ParticipantRecord {
  id: string;
  quizId: string;
  quizTitle?: string;
  loginId: string;
  password: string;
  name: string;
  createdAt: string;
  isLoggedIn?: boolean;
  activeSessionAt?: string | null;
}

export interface ResultRow {
  attemptId: string;
  participantId: string;
  loginId: string;
  name: string;
  workMode?: WorkMode;
  studentClass?: string;
  identityMembers?: IdentityMember[];
  identitySubmitted?: boolean;
  quizId: string;
  quizTitle: string;
  assessmentMode?: AssessmentMode;
  currentLevel: number;
  status: AttemptStatus;
  levelScores: Record<string, number>;
  levelRetries: Record<string, number>;
  levelAnswers?: Record<string, Record<string, string>>;
  totalScore: number;
  violations: number;
  lastViolationReason: string | null;
  updatedAt: string;
}
