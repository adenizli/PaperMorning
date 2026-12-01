/**
 * Supported research topics. A stable, small catalog shared by Account (allowed preference keys)
 * and Research (deterministic discovery queries and rule screening). No topic management domain.
 */
export interface TopicDefinition {
  key: string;
  labelTr: string;
  /** arXiv subject categories used for preprint discovery and as a strong relevance signal. */
  arxivCategories: string[];
  /** Lower-case keywords/phrases used for OpenAlex search and deterministic rule screening. */
  keywords: string[];
  /** Require topical vocabulary when the arXiv category covers unrelated fields. */
  requireKeywordMatch?: boolean;
}

export const TOPIC_CATALOG: readonly TopicDefinition[] = [
  {
    key: 'artificial-intelligence',
    labelTr: 'Yapay zekâ',
    arxivCategories: ['cs.AI', 'cs.LG', 'cs.CL'],
    keywords: [
      'machine learning',
      'neural network',
      'language model',
      'deep learning',
      'reinforcement learning',
      'artificial intelligence',
    ],
  },
  {
    key: 'machine-learning',
    labelTr: 'Makine öğrenmesi (ML)',
    arxivCategories: ['cs.LG', 'stat.ML'],
    keywords: [
      'machine learning',
      'deep learning',
      'representation learning',
      'reinforcement learning',
      'self-supervised learning',
      'neural network',
      'training dynamics',
      'model generalization',
    ],
  },
  {
    key: 'natural-language-processing',
    labelTr: 'Doğal dil işleme (NLP)',
    arxivCategories: ['cs.CL'],
    keywords: [
      'natural language processing',
      'language model',
      'machine translation',
      'text summarization',
      'information extraction',
      'question answering',
      'computational linguistics',
      'speech recognition',
    ],
  },
  {
    key: 'radio-frequency',
    labelTr: 'Radyo frekansı (RF)',
    arxivCategories: ['eess.SP', 'physics.app-ph', 'physics.ins-det', 'cs.NI'],
    requireKeywordMatch: true,
    keywords: [
      'radio frequency',
      'radio-frequency',
      'rf circuit',
      'antenna',
      'wireless communications',
      'microwave',
      'millimeter wave',
      'millimeter-wave',
      'wireless beamforming',
      'software-defined radio',
      'spectrum sensing',
      'radio propagation',
      'channel estimation',
    ],
  },
  {
    key: 'signal-processing',
    labelTr: 'Sinyal işleme',
    arxivCategories: ['eess.SP'],
    keywords: [
      'signal processing',
      'adaptive filtering',
      'spectral estimation',
      'time-frequency analysis',
      'sensor fusion',
      'signal reconstruction',
    ],
  },
  {
    key: 'wireless-networking',
    labelTr: 'Kablosuz haberleşme ve ağlar',
    arxivCategories: ['cs.NI', 'eess.SP'],
    requireKeywordMatch: true,
    keywords: [
      'wireless network',
      'wireless communication',
      'cellular network',
      'wireless sensor network',
      'wireless access',
      'wi-fi',
      'radio resource allocation',
    ],
  },
  {
    key: 'computer-vision',
    labelTr: 'Bilgisayarlı görü',
    arxivCategories: ['cs.CV', 'eess.IV'],
    keywords: [
      'computer vision',
      'image segmentation',
      'object detection',
      'visual tracking',
      'image reconstruction',
      'scene understanding',
    ],
  },
  {
    key: 'embedded-edge-computing',
    labelTr: 'Gömülü sistemler ve uç bilişim',
    arxivCategories: ['cs.AR', 'cs.DC', 'cs.OS'],
    requireKeywordMatch: true,
    keywords: [
      'embedded system',
      'edge computing',
      'edge inference',
      'microcontroller',
      'tinyml',
      'embedded inference',
      'real-time operating system',
    ],
  },
  {
    key: 'control-systems',
    labelTr: 'Kontrol sistemleri',
    arxivCategories: ['eess.SY'],
    keywords: [
      'control system',
      'feedback control',
      'model predictive control',
      'state estimation',
      'system identification',
      'robust control',
    ],
  },
  {
    key: 'computer-architecture',
    labelTr: 'Bilgisayar mimarisi',
    arxivCategories: ['cs.AR'],
    keywords: [
      'processor',
      'accelerator',
      'microarchitecture',
      'memory hierarchy',
      'hardware architecture',
      'cache coherence',
    ],
  },
  {
    key: 'quantum-physics',
    labelTr: 'Kuantum fiziği',
    arxivCategories: ['quant-ph'],
    keywords: ['quantum', 'qubit', 'entanglement', 'quantum error correction', 'quantum computing'],
  },
  {
    key: 'aerospace',
    labelTr: 'Havacılık ve uzay',
    arxivCategories: ['physics.space-ph', 'astro-ph.IM'],
    keywords: [
      'spacecraft',
      'satellite',
      'aerospace',
      'aircraft',
      'propulsion',
      'orbital',
      'aerodynamics',
      'flight dynamics',
      'space systems',
      'avionics',
    ],
  },
  {
    key: 'satellite-remote-sensing',
    labelTr: 'Uydu sistemleri ve uzaktan algılama',
    arxivCategories: ['physics.space-ph', 'astro-ph.IM', 'eess.IV'],
    requireKeywordMatch: true,
    keywords: [
      'remote sensing',
      'earth observation',
      'satellite imagery',
      'satellite constellation',
      'smallsat',
      'cubesat',
      'multispectral imaging',
    ],
  },
  {
    key: 'medicine',
    labelTr: 'Tıp',
    arxivCategories: ['q-bio.QM', 'physics.med-ph'],
    keywords: ['clinical', 'patients', 'medical', 'disease', 'diagnosis', 'therapy'],
  },
  {
    key: 'robotics',
    labelTr: 'Robotik',
    arxivCategories: ['cs.RO'],
    keywords: ['robot', 'robotic', 'manipulation', 'locomotion', 'autonomous navigation'],
  },
  {
    key: 'climate-science',
    labelTr: 'İklim bilimi',
    arxivCategories: ['physics.ao-ph'],
    keywords: ['climate', 'atmospheric', 'carbon', 'emissions', 'warming', 'precipitation'],
  },
];

const BY_KEY = new Map(TOPIC_CATALOG.map((topic) => [topic.key, topic]));

export const SUPPORTED_TOPIC_KEYS: readonly string[] = TOPIC_CATALOG.map((topic) => topic.key);

export function findTopic(key: string): TopicDefinition | undefined {
  return BY_KEY.get(key);
}

export function isSupportedTopicKey(key: string): boolean {
  return BY_KEY.has(key);
}
