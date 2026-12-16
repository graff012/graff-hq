export interface SweJobProfile {
  targetRoles?: string[];
  skills?: string[];
  locations?: string[];
}

export interface SweJobScore {
  score: number;
  isSoftwareEngineer: boolean;
  tags: string[];
}

export type ChannelCategory = 'job' | 'tech' | 'life';

interface WeightedRule {
  tag: string;
  weight: number;
  category: 'role' | 'tech' | 'modifier';
  match: (raw: string, lower: string) => boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wordMatch(lower: string, term: string): boolean {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`,
    'u',
  ).test(lower);
}

const CORE_RULES: WeightedRule[] = [
  {
    tag: 'software engineer',
    weight: 25,
    category: 'role',
    match: (_, l) => l.includes('software engineer'),
  },
  {
    tag: 'fullstack',
    weight: 22,
    category: 'role',
    match: (_, l) =>
      l.includes('full-stack') ||
      l.includes('fullstack') ||
      l.includes('full stack'),
  },
  {
    tag: 'backend',
    weight: 22,
    category: 'role',
    match: (_, l) => wordMatch(l, 'backend') || l.includes('back-end'),
  },
  {
    tag: 'frontend',
    weight: 22,
    category: 'role',
    match: (_, l) => wordMatch(l, 'frontend') || l.includes('front-end'),
  },
  {
    tag: 'разработчик',
    weight: 22,
    category: 'role',
    match: (_, l) => l.includes('разработчик'),
  },
  {
    tag: 'dasturchi',
    weight: 22,
    category: 'role',
    match: (_, l) => l.includes('dasturchi'),
  },
  {
    tag: 'программист',
    weight: 22,
    category: 'role',
    match: (_, l) => l.includes('программист'),
  },
  {
    tag: 'devops',
    weight: 20,
    category: 'role',
    match: (_, l) => wordMatch(l, 'devops'),
  },
  {
    tag: 'developer',
    weight: 18,
    category: 'role',
    match: (_, l) => wordMatch(l, 'developer'),
  },
  {
    tag: 'flutter',
    weight: 18,
    category: 'role',
    match: (_, l) => wordMatch(l, 'flutter'),
  },
  {
    tag: 'qa',
    weight: 16,
    category: 'role',
    match: (_, l) => wordMatch(l, 'qa'),
  },
  {
    tag: 'mobile',
    weight: 15,
    category: 'role',
    match: (_, l) => wordMatch(l, 'mobile'),
  },
  {
    tag: 'typescript',
    weight: 18,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'typescript'),
  },
  {
    tag: 'nestjs',
    weight: 18,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'nestjs'),
  },
  {
    tag: 'node.js',
    weight: 17,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'node.js') || wordMatch(l, 'nodejs'),
  },
  {
    tag: 'javascript',
    weight: 16,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'javascript'),
  },
  {
    tag: 'python',
    weight: 16,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'python'),
  },
  {
    tag: 'odoo',
    weight: 16,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'odoo'),
  },
  {
    tag: 'next.js',
    weight: 16,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'next.js') || wordMatch(l, 'nextjs'),
  },
  {
    tag: 'react',
    weight: 15,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'react'),
  },
  {
    tag: 'vue',
    weight: 15,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'vue') || wordMatch(l, 'vue.js'),
  },
  {
    tag: 'postgres',
    weight: 15,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'postgresql') || wordMatch(l, 'postgres'),
  },
  {
    tag: 'go',
    weight: 15,
    category: 'tech',
    match: (raw, l) =>
      /\bGo\b/.test(raw) ||
      wordMatch(l, 'golang') ||
      /\bgo\s+(?:developer|engineer|backend|разработчик|dasturchi)\b/i.test(l),
  },
  {
    tag: 'java',
    weight: 15,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'java'),
  },
  {
    tag: 'docker',
    weight: 14,
    category: 'tech',
    match: (_, l) => wordMatch(l, 'docker'),
  },
  {
    tag: 'senior',
    weight: 7,
    category: 'modifier',
    match: (_, l) => wordMatch(l, 'senior'),
  },
  {
    tag: 'middle',
    weight: 6,
    category: 'modifier',
    match: (_, l) => wordMatch(l, 'middle'),
  },
  {
    tag: 'intern',
    weight: 5,
    category: 'modifier',
    match: (_, l) => wordMatch(l, 'intern'),
  },
  {
    tag: 'remote',
    weight: 5,
    category: 'modifier',
    match: (_, l) => wordMatch(l, 'remote'),
  },
  {
    tag: 'tashkent',
    weight: 5,
    category: 'modifier',
    match: (_, l) =>
      l.includes('tashkent') || l.includes('ташкент') || l.includes('toshkent'),
  },
  {
    tag: 'uzbekistan',
    weight: 5,
    category: 'modifier',
    match: (_, l) =>
      l.includes('uzbekistan') ||
      l.includes('узбекистан') ||
      l.includes("o'zbekiston"),
  },
];

const NON_SWE_TERMS = [
  'driver',
  'courier',
  'cashier',
  'accountant',
  'sales manager',
  'водитель',
  'курьер',
  'кассир',
  'бухгалтер',
  'менеджер по продажам',
  'haydovchi',
  'kuryer',
  'kassir',
  'buxgalter',
  'sotuv menejeri',
  'call center',
  'колл-центр',
  'грузчик',
  'официант',
];

function matchProfileTerm(lowerText: string, rawTerm: string): boolean {
  const term = rawTerm.trim().toLowerCase();
  if (!term) return false;
  if (term.length <= 4 && /^[a-z0-9.+#-]+$/i.test(term)) {
    return wordMatch(lowerText, term);
  }
  return lowerText.includes(term);
}

/** Deterministically score a job listing for Software Engineering relevance ($0 AI cost). */
export function scoreSoftwareEngineerJob(
  text: string,
  profile?: SweJobProfile,
): SweJobScore {
  const raw = text.trim();
  if (!raw) return { score: 0, isSoftwareEngineer: false, tags: [] };
  const lower = raw.toLowerCase();

  let score = 0;
  let hasTechOrRole = false;
  const matched = new Map<string, number>();

  for (const rule of CORE_RULES) {
    if (rule.match(raw, lower)) {
      score += rule.weight;
      if (rule.category === 'role' || rule.category === 'tech') {
        hasTechOrRole = true;
      }
      matched.set(rule.tag, Math.max(matched.get(rule.tag) ?? 0, rule.weight));
    }
  }

  if (profile) {
    for (const role of profile.targetRoles ?? []) {
      const clean = role.trim();
      if (clean && matchProfileTerm(lower, clean)) {
        score += 15;
        hasTechOrRole = true;
        const key = clean.toLowerCase();
        matched.set(key, Math.max(matched.get(key) ?? 0, 24));
      }
    }
    for (const skill of profile.skills ?? []) {
      const clean = skill.trim();
      if (clean && matchProfileTerm(lower, clean)) {
        score += 12;
        hasTechOrRole = true;
        const key = clean.toLowerCase();
        matched.set(key, Math.max(matched.get(key) ?? 0, 20));
      }
    }
    for (const loc of profile.locations ?? []) {
      const clean = loc.trim();
      if (clean && matchProfileTerm(lower, clean)) {
        score += 6;
        const key = clean.toLowerCase();
        matched.set(key, Math.max(matched.get(key) ?? 0, 8));
      }
    }
  }

  const hasNonSwePenalty = NON_SWE_TERMS.some((term) =>
    matchProfileTerm(lower, term),
  );
  if (hasNonSwePenalty) {
    score -= hasTechOrRole ? 15 : 40;
  }

  const normalized = Math.max(0, Math.min(100, Math.round(score)));
  const tags = [...matched.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([tag]) => tag);

  return {
    score: normalized,
    isSoftwareEngineer: normalized >= 15,
    tags,
  };
}

const JOB_CHANNELS = new Set([
  'uzdev_jobs',
  'forfrontend',
  'frontendjobo',
  'ishmi_ish',
  'joblinkuz',
  'jobmakon',
  'click_jobs',
  'abubakr_mustafoyev',
  'unilance',
  'ustozshogird',
]);

const TECH_CHANNELS = new Set([
  'pivotuzbekistan',
  'aimastava',
  'itmarket_uz',
  'najottalim',
  'webmakon',
  'linuxgram',
  'uzcombinator',
  'javohir_webdev',
  'khumoyun_codes',
  'computer_science_and_programming',
  'fikrlog',
  'voicelabio',
]);

const TECH_KEYWORDS = [
  'artificial intelligence',
  'machine learning',
  'software engineering',
  'typescript',
  'javascript',
  'node.js',
  'nestjs',
  'python',
  'postgresql',
  'postgres',
  'kubernetes',
  'docker',
  'github',
  'openai',
  'anthropic',
  'claude',
  'deepseek',
  'llm',
  'chatgpt',
  'grok',
  'xai',
  'нейросет',
  'искусственн',
  "sun'iy intellekt",
  'dasturlash',
  'программирован',
  'open source',
  'programming',
  'backend',
  'frontend',
  'devops',
];

function isStrongVacancyText(text: string): boolean {
  const lower = text.toLowerCase();
  if (
    /https?:\/\/(?:[a-z0-9-]+\.)?hh\.(?:uz|ru)\/vacancy\/[1-9]\d*/i.test(text)
  )
    return true;
  if (
    /\b(?:vakansiya|ishga taklif|ish o['’`]?rni|we['’]?re hiring|we are hiring|is hiring|job opening|open position)\b/i.test(
      lower,
    ) ||
    /ваканси[яию]|требуется\s+(?:разработчик|программист|инженер|frontend|backend|fullstack|devops|qa)|ищем\s+(?:разработчика|программиста|инженера)/i.test(
      lower,
    )
  ) {
    return true;
  }
  const hasSalaryOrApply =
    /(?:maosh|оклад|зарплата|з\/п|salary)\s*[:—-]/i.test(lower) ||
    /\b(?:резюме|cv|tg|telegram)\s*[:—-]\s*@/i.test(lower);
  if (hasSalaryOrApply && scoreSoftwareEngineerJob(text).isSoftwareEngineer) {
    return true;
  }
  return false;
}

/** Classify a synced Telegram channel post into job, tech, or life ($0 AI cost). */
export function classifyChannelPost(
  channelUsername: string,
  text: string,
): ChannelCategory {
  const channel = channelUsername.trim().replace(/^@+/, '').toLowerCase();
  if (JOB_CHANNELS.has(channel) || isStrongVacancyText(text)) {
    return 'job';
  }
  if (TECH_CHANNELS.has(channel)) {
    return 'tech';
  }
  const lower = text.toLowerCase();
  const hasTech = TECH_KEYWORDS.some((kw) =>
    kw.length <= 4 && /^[a-z0-9]+$/i.test(kw)
      ? wordMatch(lower, kw)
      : lower.includes(kw),
  );
  return hasTech ? 'tech' : 'life';
}
