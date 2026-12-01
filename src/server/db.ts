import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LevelConfig } from '../types.ts';

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'quiz.db');
const db = new Database(dbPath);

// Tuned for 500+ concurrent quiz users
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS quizzes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    assessment_mode TEXT NOT NULL DEFAULT 'level',
    total_levels INTEGER NOT NULL DEFAULT 1,
    global_duration_minutes INTEGER NOT NULL DEFAULT 45,
    level_configs TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    quiz_id TEXT NOT NULL,
    level INTEGER NOT NULL,
    question_type TEXT NOT NULL DEFAULT 'single_choice',
    question_text TEXT NOT NULL,
    question_text_after TEXT,
    image_url TEXT,
    options TEXT NOT NULL,
    correct_answer TEXT NOT NULL,
    points INTEGER NOT NULL DEFAULT 10,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_questions_quiz_level ON questions(quiz_id, level, sort_order);

  CREATE TABLE IF NOT EXISTS participants (
    id TEXT PRIMARY KEY,
    quiz_id TEXT NOT NULL,
    login_id TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    name TEXT NOT NULL,
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_participants_quiz ON participants(quiz_id);

  CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL,
    quiz_id TEXT NOT NULL,
    current_level INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'in_progress',
    level_scores TEXT NOT NULL DEFAULT '{}',
    level_retries TEXT NOT NULL DEFAULT '{}',
    level_answers TEXT NOT NULL DEFAULT '{}',
    total_score INTEGER NOT NULL DEFAULT 0,
    violations INTEGER NOT NULL DEFAULT 0,
    last_violation_reason TEXT,
    work_mode TEXT NOT NULL DEFAULT 'individual',
    student_class TEXT NOT NULL DEFAULT '',
    identity_members TEXT NOT NULL DEFAULT '[]',
    identity_submitted INTEGER NOT NULL DEFAULT 0,
    quiz_started INTEGER NOT NULL DEFAULT 0,
    quiz_started_at TEXT,
    level_started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(participant_id, quiz_id),
    FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_attempts_quiz ON attempts(quiz_id, total_score DESC);
`);

// Safe migrations for existing quiz.db files
const quizColumns = db.prepare('PRAGMA table_info(quizzes)').all() as Array<{ name: string }>;
if (!quizColumns.some((c) => c.name === 'global_duration_minutes')) {
  db.exec('ALTER TABLE quizzes ADD COLUMN global_duration_minutes INTEGER NOT NULL DEFAULT 45');
}
if (!quizColumns.some((c) => c.name === 'assessment_mode')) {
  db.exec("ALTER TABLE quizzes ADD COLUMN assessment_mode TEXT NOT NULL DEFAULT 'level'");
}

const attemptColumns = db.prepare('PRAGMA table_info(attempts)').all() as Array<{ name: string }>;
if (!attemptColumns.some((c) => c.name === 'quiz_started_at')) {
  db.exec('ALTER TABLE attempts ADD COLUMN quiz_started_at TEXT');
  db.exec('UPDATE attempts SET quiz_started_at = level_started_at WHERE quiz_started_at IS NULL');
}
if (!attemptColumns.some((c) => c.name === 'level_retries')) {
  db.exec("ALTER TABLE attempts ADD COLUMN level_retries TEXT NOT NULL DEFAULT '{}'");
}
if (!attemptColumns.some((c) => c.name === 'work_mode')) {
  db.exec("ALTER TABLE attempts ADD COLUMN work_mode TEXT NOT NULL DEFAULT 'individual'");
}
if (!attemptColumns.some((c) => c.name === 'student_class')) {
  db.exec("ALTER TABLE attempts ADD COLUMN student_class TEXT NOT NULL DEFAULT ''");
}
if (!attemptColumns.some((c) => c.name === 'identity_members')) {
  db.exec("ALTER TABLE attempts ADD COLUMN identity_members TEXT NOT NULL DEFAULT '[]'");
}
if (!attemptColumns.some((c) => c.name === 'identity_submitted')) {
  db.exec('ALTER TABLE attempts ADD COLUMN identity_submitted INTEGER NOT NULL DEFAULT 0');
}
if (!attemptColumns.some((c) => c.name === 'quiz_started')) {
  db.exec('ALTER TABLE attempts ADD COLUMN quiz_started INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE attempts SET quiz_started = 1 WHERE identity_submitted = 1');
}

// Migrate legacy attempts table (UNIQUE(participant_id) -> UNIQUE(participant_id, quiz_id))
// so a participant's previous quiz answers are preserved when moved to a new quiz package
const attemptsMaster = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attempts'")
  .get() as { sql?: string } | undefined;
if (attemptsMaster?.sql && !/UNIQUE\s*\(\s*participant_id\s*,\s*quiz_id\s*\)/i.test(attemptsMaster.sql)) {
  db.pragma('foreign_keys = OFF');
  try {
    const migrateTx = db.transaction(() => {
      db.exec(`
        CREATE TABLE attempts_new (
          id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL,
          quiz_id TEXT NOT NULL,
          current_level INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'in_progress',
          level_scores TEXT NOT NULL DEFAULT '{}',
          level_retries TEXT NOT NULL DEFAULT '{}',
          level_answers TEXT NOT NULL DEFAULT '{}',
          total_score INTEGER NOT NULL DEFAULT 0,
          violations INTEGER NOT NULL DEFAULT 0,
          last_violation_reason TEXT,
          work_mode TEXT NOT NULL DEFAULT 'individual',
          student_class TEXT NOT NULL DEFAULT '',
          identity_members TEXT NOT NULL DEFAULT '[]',
          identity_submitted INTEGER NOT NULL DEFAULT 0,
          quiz_started INTEGER NOT NULL DEFAULT 0,
          quiz_started_at TEXT,
          level_started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(participant_id, quiz_id),
          FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE,
          FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
        );

        INSERT INTO attempts_new (
          id, participant_id, quiz_id, current_level, status,
          level_scores, level_retries, level_answers, total_score, violations,
          last_violation_reason, work_mode, student_class, identity_members,
          identity_submitted, quiz_started, quiz_started_at, level_started_at, updated_at
        )
        SELECT
          id, participant_id, quiz_id, current_level, status,
          level_scores, level_retries, level_answers, total_score, violations,
          last_violation_reason, work_mode, student_class, identity_members,
          identity_submitted, quiz_started, quiz_started_at, level_started_at, updated_at
        FROM attempts;

        DROP TABLE attempts;
        ALTER TABLE attempts_new RENAME TO attempts;
        CREATE INDEX IF NOT EXISTS idx_attempts_quiz ON attempts(quiz_id, total_score DESC);
      `);
    });
    migrateTx();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

const participantColumns = db.prepare('PRAGMA table_info(participants)').all() as Array<{ name: string }>;
if (!participantColumns.some((c) => c.name === 'session_version')) {
  db.exec('ALTER TABLE participants ADD COLUMN session_version INTEGER NOT NULL DEFAULT 1');
}

const questionColumns = db.prepare('PRAGMA table_info(questions)').all() as Array<{ name: string }>;
if (!questionColumns.some((c) => c.name === 'question_type')) {
  db.exec("ALTER TABLE questions ADD COLUMN question_type TEXT NOT NULL DEFAULT 'single_choice'");
}
if (!questionColumns.some((c) => c.name === 'question_text_after')) {
  db.exec('ALTER TABLE questions ADD COLUMN question_text_after TEXT');
}

db.prepare('UPDATE quizzes SET description = ? WHERE description = ?').run(
  '',
  'Evaluasi bertahap 3 level dengan ambang batas kelulusan per tahap.'
);

function seedInitialData() {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM quizzes').get() as { cnt: number };
  if (row.cnt > 0) return;

  const now = new Date().toISOString();
  const quizId = crypto.randomUUID();
  const levelConfigs: LevelConfig[] = [
    { level: 1, title: 'Dasar & Logika Kuantitatif', minPassingScore: 20 },
    { level: 2, title: 'Analisis Aljabar & Geometri', minPassingScore: 20 },
    { level: 3, title: 'Pemecahan Masalah Tingkat Lanjut', minPassingScore: 0 },
  ];

  const insertQuiz = db.prepare(`
    INSERT INTO quizzes (id, title, description, total_levels, global_duration_minutes, level_configs, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertQuestion = db.prepare(`
    INSERT INTO questions (id, quiz_id, level, question_text, image_url, options, correct_answer, points, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertParticipant = db.prepare(`
    INSERT INTO participants (id, quiz_id, login_id, password, name, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    insertQuiz.run(
      quizId,
      'Olimpiade Sains & Matematika Bertingkat',
      '',
      3,
      45,
      JSON.stringify(levelConfigs),
      1,
      now
    );

    const sampleQuestions = [
      {
        level: 1,
        questionText: 'Jika $2x + 5 = 17$, berapakah nilai dari $3x - 4$?',
        imageUrl: null,
        options: { A: '$12$', B: '$14$', C: '$16$', D: '$18$', E: '$20$' },
        correctAnswer: 'B',
        points: 10,
        sortOrder: 1,
      },
      {
        level: 1,
        questionText: 'Perhatikan gambar segitiga siku-siku $ABC$ dengan sudut siku-siku di $C$, dan garis tinggi $CD \\perp AB$. Jika panjang $AD = 9\\text{ cm}$ dan $DB = 16\\text{ cm}$, maka panjang garis tinggi $CD$ adalah...',
        imageUrl: '/src/assets/images/math_geometry_sample_1794715796645.jpg',
        options: { A: '$10\\text{ cm}$', B: '$12\\text{ cm}$', C: '$13\\text{ cm}$', D: '$14\\text{ cm}$', E: '$15\\text{ cm}$' },
        correctAnswer: 'B',
        points: 15,
        sortOrder: 2,
      },
      {
        level: 1,
        questionText: 'Himpunan penyelesaian dari pertidaksamaan kuadrat $x^2 - 5x + 6 \\le 0$ adalah...',
        imageUrl: null,
        options: {
          A: '$x \\le 2$ atau $x \\ge 3$',
          B: '$2 \\le x \\le 3$',
          C: '$-3 \\le x \\le -2$',
          D: '$x < 2$ atau $x > 3$',
          E: '$1 \\le x \\le 6$',
        },
        correctAnswer: 'B',
        points: 15,
        sortOrder: 3,
      },
      {
        level: 2,
        questionText: 'Nilai dari integral tentu $\\int_{0}^{2} (3x^2 + 2x)\\,dx$ adalah...',
        imageUrl: null,
        options: { A: '$8$', B: '$10$', C: '$12$', D: '$14$', E: '$16$' },
        correctAnswer: 'C',
        points: 20,
        sortOrder: 1,
      },
      {
        level: 2,
        questionText: 'Diketahui matriks $A = \\begin{pmatrix} 2 & 1 \\\\ 5 & 3 \\end{pmatrix}$. Invers dari matriks $A$ adalah $A^{-1} = \\dots$',
        imageUrl: null,
        options: {
          A: '$\\begin{pmatrix} 3 & -1 \\\\ -5 & 2 \\end{pmatrix}$',
          B: '$\\begin{pmatrix} 3 & 1 \\\\ 5 & 2 \\end{pmatrix}$',
          C: '$\\begin{pmatrix} 2 & -1 \\\\ -5 & 3 \\end{pmatrix}$',
          D: '$\\begin{pmatrix} -3 & 1 \\\\ 5 & -2 \\end{pmatrix}$',
          E: '$\\begin{pmatrix} 1 & -3 \\\\ -2 & 5 \\end{pmatrix}$',
        },
        correctAnswer: 'A',
        points: 20,
        sortOrder: 2,
      },
      {
        level: 3,
        questionText: 'Tentukan nilai limit berikut: $$\\lim_{x \\to 0} \\frac{\\sin(4x)}{2x}$$',
        imageUrl: null,
        options: { A: '$0$', B: '$1$', C: '$2$', D: '$4$', E: '$\\infty$' },
        correctAnswer: 'C',
        points: 25,
        sortOrder: 1,
      },
      {
        level: 3,
        questionText: 'Suatu deret geometri tak hingga memiliki suku pertama $a = 12$ dan rasio $r = \\frac{1}{3}$. Jumlah seluruh suku deret tersebut adalah...',
        imageUrl: null,
        options: { A: '$15$', B: '$16$', C: '$18$', D: '$24$', E: '$36$' },
        correctAnswer: 'C',
        points: 25,
        sortOrder: 2,
      },
    ];

    for (const q of sampleQuestions) {
      insertQuestion.run(
        crypto.randomUUID(),
        quizId,
        q.level,
        q.questionText,
        q.imageUrl,
        JSON.stringify(q.options),
        q.correctAnswer,
        q.points,
        q.sortOrder,
        now
      );
    }

    const demoParticipants = [
      { loginId: 'PESERTA-001', password: 'KUIS2026A', name: 'Raka Pratama' },
      { loginId: 'PESERTA-002', password: 'KUIS2026B', name: 'Nadia Kusuma' },
      { loginId: 'PESERTA-003', password: 'KUIS2026C', name: 'Dimas Aditya' },
      { loginId: 'PESERTA-004', password: 'KUIS2026D', name: 'Siti Rahmawati' },
      { loginId: 'PESERTA-005', password: 'KUIS2026E', name: 'Bima Nugroho' },
    ];

    for (const p of demoParticipants) {
      insertParticipant.run(crypto.randomUUID(), quizId, p.loginId, p.password, p.name, now);
    }
  });

  tx();
}

seedInitialData();

export default db;
