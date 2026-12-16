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

export interface ExtractedJobFields {
  role: string;
  company: string | null;
  experience: string | null;
  salary: string | null;
  location: string | null;
  summaryLine: string;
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

const NON_SWE_PROMO_ROLES = [
  'videograf',
  'montaj',
  'montajchi',
  'smm',
  'targetolog',
  'grafik dizayner',
  'motion dizayner',
  'kopirayter',
  'sotuv menejeri',
  'kuryer',
  'haydovchi',
  'buxgalter',
  'kassir',
];

function matchProfileTerm(lowerText: string, rawTerm: string): boolean {
  const term = rawTerm.trim().toLowerCase();
  if (!term) return false;
  if (term.length <= 4 && /^[a-z0-9.+#-]+$/i.test(term)) {
    return wordMatch(lowerText, term);
  }
  return lowerText.includes(term);
}

/** Detect candidate / job-seeker posts ("looking for a job") across UZ, RU, and EN. */
export function isJobSeekerPost(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower) return false;

  // Uzbek candidate templates and phrases
  if (
    lower.includes('ish joyi kerak') ||
    lower.includes('ish izlayapman') ||
    lower.includes('ish qidiryapman') ||
    lower.includes('shogird kerak') ||
    lower.includes('ustoz kerak') ||
    lower.includes('stajirovka izlayapman') ||
    lower.includes('amaliyot izlayapman') ||
    /kasbi\s*[:—-]\s*vaqtincha\s+ishsiz/u.test(lower) ||
    /(?:^|[^\p{L}\p{N}])#(?:xodim|ishkerak|ish_kerak)(?![\p{L}\p{N}])/u.test(
      lower,
    )
  ) {
    return true;
  }

  // Classic @ustozshogird candidate card: "Xodim:" paired with "Yosh:" / "Texnologiya:" / "Aloqa:"
  if (
    /(?:^|[^\p{L}\p{N}])xodim\s*[:—-]/u.test(lower) &&
    /(?:^|[^\p{L}\p{N}])(?:yosh|texnologiya|aloqa)\s*[:—-]/u.test(lower)
  ) {
    return true;
  }

  // Russian job-seeker phrases (avoiding false positives on hiring "Резюме: @hr_contact")
  if (
    lower.includes('ищу работу') ||
    lower.includes('в поиске работы') ||
    lower.includes('рассмотрю предложения') ||
    lower.includes('ищу стажировку') ||
    lower.includes('ищу проект') ||
    /(?:^|[^\p{L}\p{N}])#резюме(?![\p{L}\p{N}])/u.test(lower) ||
    /(?:^|[^\p{L}\p{N}])резюме\s*:(?!\s*(?:@|https?:\/\/|t\.me\/|[a-z0-9._%+-]+@))/iu.test(
      lower,
    )
  ) {
    return true;
  }

  // English job-seeker phrases
  if (
    lower.includes('looking for a job') ||
    lower.includes('seeking a role') ||
    lower.includes('open to work') ||
    /(?:^|[^\p{L}\p{N}])#opentowork(?![\p{L}\p{N}])/u.test(lower) ||
    wordMatch(lower, 'hire me') ||
    wordMatch(lower, 'my resume')
  ) {
    return true;
  }

  return false;
}

/** Reject IT quizzes, course/bootcamp ads, and pure non-SWE roles when no clear SWE role is present. */
export function isNonJobPromoOrQuiz(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();

  // IT quizzes
  if (
    lower.includes('kunlik it 5 savol') ||
    /(?:^|[^\p{L}\p{N}])savol\s*:/u.test(lower) ||
    wordMatch(lower, 'quiz')
  ) {
    return true;
  }

  // Course / bootcamp ads
  if (
    lower.includes('kursga yoziling') ||
    lower.includes('bepul dars') ||
    wordMatch(lower, 'vebinar') ||
    lower.includes('bootcampga qabul')
  ) {
    return true;
  }

  const hasClearSweRole = CORE_RULES.some(
    (rule) => rule.category === 'role' && rule.match(raw, lower),
  );
  if (hasClearSweRole) return false;

  return NON_SWE_PROMO_ROLES.some((role) =>
    role.includes(' ') ? lower.includes(role) : wordMatch(lower, role),
  );
}

/** Deterministically score a job listing for Software Engineering relevance ($0 AI cost). */
export function scoreSoftwareEngineerJob(
  text: string,
  profile?: SweJobProfile,
): SweJobScore {
  const raw = text.trim();
  if (!raw) return { score: 0, isSoftwareEngineer: false, tags: [] };
  if (isJobSeekerPost(raw) || isNonJobPromoOrQuiz(raw)) {
    return { score: 0, isSoftwareEngineer: false, tags: [] };
  }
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
    isSoftwareEngineer: hasTechOrRole && normalized >= 15,
    tags,
  };
}

const JOB_FIELD_STOP_LOOKAHEAD = String.raw`(?=\s+(?:Kompaniya|Company|Компания|Idora|Tajriba|Experience|Опыт(?:\s+работы)?|Maosh|Salary|Зарплата|Оклад|З\/П|Narxi|Manzil|Hudud|Location|Локация|Work\s*format|Format|Формат|Texnologiya|Ko['’\x60]?nikmalar|Stack|Стек|Skills|Employment|Responsibilities|Talablar|Requirements|Требования|Aloqa|Contact|Контакты|Telegram|TG|CV|Резюме|Vazifalar|Duties|Обязанности|Batafsil|Obuna)\s*[:—-]|[\n|•]|,(?=\s|$)|$)`;

function truncatePlain(value: string, max: number): string {
  const cleaned = value
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:;|•,\s]+|[-–—:;|•,\s]+$/g, '')
    .trim();
  if (!cleaned) return '';
  const chars = [...cleaned];
  if (chars.length <= max) return cleaned;
  return `${chars
    .slice(0, Math.max(1, max - 1))
    .join('')
    .trim()}…`;
}

function stripDecorationsKeepDelimiters(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(
      /\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\uFE0E\uFE0F\u200D]/gu,
      ' ',
    )
    .replace(
      /((?:Manzil|Hudud|Location|Локация|Kompaniya|Company|Компания|Idora|Lavozim|Position|Должность)\s*[:—-]\s*)#([\p{L}\p{N}_-]+)/giu,
      '$1$2',
    )
    .replace(
      /#([\p{L}\p{N}_-]+)(?=\s+(?:Developer|Engineer|Dasturchi|Разработчик|Программист|Muhandis|Architect|DevOps|QA)\b)/giu,
      '$1',
    )
    .replace(/#[\p{L}\p{N}_-]+/gu, ' ')
    .replace(/[●▪▫▸▹◆◇★☆✓✔✦✧━─│┌┐└┘├┤┬┴┼]/gu, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function normalizeExperience(rawExp: string): string | null {
  const rangeMatch =
    /(\d+)\s*[-–—]\s*(\d+)\s*(?:yil|years?|yrs?|лет|года|год)/iu.exec(rawExp);
  if (rangeMatch) {
    return `${rangeMatch[1]}-${rangeMatch[2]}y exp`;
  }
  const plusMatch = /(\d+)\+\s*(?:yil|years?|yrs?|лет|года|год)/iu.exec(rawExp);
  if (plusMatch) {
    return `${plusMatch[1]}+ yrs exp`;
  }
  const clean = truncatePlain(rawExp, 30);
  return clean || null;
}

function normalizeSalary(rawSalary: string): string | null {
  if (/kelishil|договор|negotiable/iu.test(rawSalary)) {
    return 'Negotiable';
  }
  const clean = truncatePlain(rawSalary, 35);
  return clean || null;
}

function normalizeLocation(rawLocation: string): string | null {
  const normalized = rawLocation
    .replace(/ташкентская\s+область|toshkent\s+viloyati/giu, 'Tashkent Region')
    .replace(
      /(?<![\p{L}\p{N}])(?:toshkent|ташкент)(?![\p{L}\p{N}])/giu,
      'Tashkent',
    )
    .replace(
      /(?<![\p{L}\p{N}])(?:o['’`]?zbekiston|узбекистан)(?![\p{L}\p{N}])/giu,
      'Uzbekistan',
    )
    .replace(/masofaviy|удаленн?о|удалённо|удаленка/giu, 'Remote');
  const clean = truncatePlain(normalized, 40);
  return clean || null;
}

/** Deterministically extract clean plain-text fields from a job post without AI. */
export function extractJobSummary(text: string): ExtractedJobFields {
  const cleaned = stripDecorationsKeepDelimiters(text);
  if (!cleaned) {
    return {
      role: 'Software Engineer',
      company: null,
      experience: null,
      salary: null,
      location: null,
      summaryLine: 'Details in post',
    };
  }

  const companyMatch = new RegExp(
    String.raw`(?:Kompaniya|Company|Компания|Idora)\s*[:—-]\s*(.+?)${JOB_FIELD_STOP_LOOKAHEAD}`,
    'iu',
  ).exec(cleaned);
  const company = companyMatch
    ? truncatePlain(companyMatch[1]!, 50) || null
    : null;

  const expLabeled = new RegExp(
    String.raw`(?:Tajriba|Experience|Опыт(?:\s+работы)?)\s*[:—-]\s*(.+?)${JOB_FIELD_STOP_LOOKAHEAD}`,
    'iu',
  ).exec(cleaned);
  let experience: string | null = expLabeled
    ? normalizeExperience(expLabeled[1]!)
    : null;
  if (!experience) {
    const inlineExp =
      /(\d+\s*[-–—]\s*\d+|\d+\+)\s*(?:yil|years?|yrs?|лет|года|год)/iu.exec(
        cleaned,
      );
    if (inlineExp) {
      experience = normalizeExperience(inlineExp[0]);
    }
  }

  const salaryLabeled = new RegExp(
    String.raw`(?:Maosh|Salary|Зарплата|Оклад|З\/П|Narxi)\s*[:—-]\s*(.+?)${JOB_FIELD_STOP_LOOKAHEAD}`,
    'iu',
  ).exec(cleaned);
  let salary: string | null = salaryLabeled
    ? normalizeSalary(salaryLabeled[1]!)
    : null;
  if (!salary) {
    const inlineSalary =
      /(?:from\s+|ot\s+|от\s+|up\s+to\s+|до\s+)?\$\s*\d[\d\s,.]*(?:\s*[-–—]\s*\$?\s*\d[\d\s,.]*)?(?:\s*(?:k|USD))?|\d[\d\s,.]*(?:\s*[-–—]\s*\d[\d\s,.]*)?\s*(?:USD|\$)/iu.exec(
        cleaned,
      );
    if (inlineSalary) {
      salary = normalizeSalary(inlineSalary[0]);
    }
  }

  const locLabeled = new RegExp(
    String.raw`(?:Manzil|Hudud|Location|Локация|Work\s*format|Format|Формат)\s*[:—-]\s*(.+?)${JOB_FIELD_STOP_LOOKAHEAD}`,
    'iu',
  ).exec(cleaned);
  let location: string | null = locLabeled
    ? normalizeLocation(locLabeled[1]!)
    : null;
  if (!location) {
    const locParts: string[] = [];
    if (/tashkent|toshkent|ташкент/iu.test(cleaned)) locParts.push('Tashkent');
    else if (/uzbekistan|узбекистан|o['’`]?zbekiston/iu.test(cleaned)) {
      locParts.push('Uzbekistan');
    }
    if (/\bremote\b|masofaviy|удаленн?о|удалённо|удаленка/iu.test(cleaned)) {
      locParts.push('Remote');
    }
    if (locParts.length > 0) {
      location = truncatePlain(locParts.join(' / '), 40) || null;
    }
  }

  const firstFieldMatch =
    /(?:Kompaniya|Company|Компания|Idora|Tajriba|Experience|Опыт(?:\s+работы)?|Maosh|Salary|Зарплата|Оклад|З\/П|Narxi|Manzil|Hudud|Location|Локация|Work\s*format|Format|Формат)\s*[:—-]/iu.exec(
      cleaned,
    );
  const roleRegion = firstFieldMatch
    ? cleaned.slice(0, firstFieldMatch.index)
    : cleaned;
  const segments = roleRegion
    .split(/[\n•|]+/)
    .map((segment) =>
      segment
        .replace(
          /^(?:vakansiya|вакансия|ishga\s+taklif|ish\s+o['’`]?rni|xodim\s+kerak|job\s+opening|position|lavozim|должность)\s*[:—-]?\s*/iu,
          '',
        )
        .replace(
          /(?:\s+(?:kerak|требуется|vakansiya|вакансия))+[.!:;,\s-]*$/iu,
          '',
        )
        .trim(),
    )
    .filter(Boolean);

  const GENERIC_ROLE_RE =
    /^(?:xodim|developer|engineer|dasturchi|разработчик|программист|vacancy|вакансия|vakansiya)$/iu;
  let roleCandidate = segments.find((seg) => !GENERIC_ROLE_RE.test(seg)) ?? '';
  if (!roleCandidate) {
    const hiringMatch =
      /(?:is\s+hiring|looking\s+for|hiring|ищем|требуется)\s+(?:an?\s+)?([^\n,.!?;]+?)(?:\s+(?:in|at|for|to|в|на)\s+|[\n,.!?;]|$)/iu.exec(
        cleaned,
      );
    if (hiringMatch && !GENERIC_ROLE_RE.test(hiringMatch[1]!.trim())) {
      roleCandidate = hiringMatch[1]!.trim();
    }
  }
  if (!roleCandidate) {
    const techMatch =
      /(?:Texnologiya|Stack|Стек|Skills)\s*[:—-]\s*([^\n|•]+)/iu.exec(cleaned);
    if (techMatch) {
      const topTech = techMatch[1]!
        .split(/[,/;]+/)
        .map((t) => truncatePlain(t, 24))
        .filter(Boolean)
        .slice(0, 3)
        .join(' / ');
      if (topTech) {
        roleCandidate = `${topTech} Developer`;
      }
    }
  }
  const role =
    truncatePlain(roleCandidate || segments[0] || '', 85) ||
    'Software Engineer';

  const summaryParts = [company, experience, salary, location].filter(
    (part): part is string => Boolean(part),
  );
  const summaryLine =
    summaryParts.length > 0 ? summaryParts.join(' · ') : 'Details in post';

  return {
    role,
    company,
    experience,
    salary,
    location,
    summaryLine,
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
