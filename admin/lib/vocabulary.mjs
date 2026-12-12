/**
 * A general photo vocabulary for image-only tag ideas (scored with CLIP), and
 * the rules that turn an idea into a tag in the user's own style:
 *   1. If the idea (or a plural/singular form, or a synonym) is already one of
 *      the user's tags, suggest that tag exactly as they spell it.
 *   2. Otherwise write it the way the user writes tags: case, word separator,
 *      and singular/plural — learned from their existing tags, separately for
 *      group nouns ("dogs", "flowers") and single things ("heron", "boat").
 *
 * Entry syntax: "name|synonym,synonym" ; a leading "*" marks a group noun
 * (usually plural, e.g. *dog → "dogs"); "~" marks uncountable / never plural.
 */
const LISTS = {
  place: 'beach|coast,shore,seaside;~sea|ocean,seascape;harbour|harbor,port;bay;cliff|cliffs,clifftop;island;lake;river;canal;pond;waterfall;~waves|surf;mountain|mountains,peak,alps;hill|hills;valley;forest|woods,woodland;jungle;desert;field|meadow,farmland;~countryside|rural;village;town|old town;city|cityscape,urban;skyline|skyscrapers,high rise;street|road;alley|lane;square|plaza,piazza;park;garden|gardens;market|bazaar,market stall;~nature;~landscape|scenery,view;cave;volcano;glacier;beach hut;pier|jetty;promenade|seafront;viewpoint|lookout;campsite|camping;vineyard;orchard;farm',
  water: '~water;lagoon;stream|brook;~rapids;fountain;swimming pool|pool;hot spring;reflection;~ice;~fog|mist;~rain;~snow;~frost;~storm|thunderstorm;rainbow;~clouds|cloudy sky;~blue sky;~sunshine|sunny',
  light: 'sunset|dusk;sunrise|dawn;~night|night time,evening;~golden hour;~silhouette;~stars|night sky,milky way;moon;~fireworks;~candlelight|candles;~neon|neon lights;~shadow|shadows;~light|lights,lighting',
  building: 'church|chapel;cathedral;castle;palace;temple;mosque;tower;bridge;lighthouse;windmill;ruins|ruin,ancient ruins;monument|memorial;statue|sculpture;museum;gallery;stadium|arena;theatre|theater;station|train station,railway station;airport;skyscraper;house|home;cottage;barn;hotel;restaurant;cafe|coffee shop;bar|pub;shop|store;kitchen;bedroom;living room;office;library;hospital;school;arch|archway;door|doorway;window;staircase|steps,stairs;roof|rooftop;balcony;wall|stone wall;fence;gate;tunnel;mural|graffiti,street art;mosaic;stained glass;tiles;column|columns',
  animal: '*dog|puppy;*cat|kitten;*bird;*duck;*goose;*swan;*chicken|hen;*cow|cattle;*horse|pony;*sheep|lamb;*goat;*pig;*deer;*alpaca|llama;*donkey;*rabbit;*squirrel;*fish;*bee;*butterfly;*insect|bug;*spider;seagull|gull;pigeon;robin;owl;eagle;hawk;heron;parrot|parakeet;peacock;flamingo;penguin;crab;jellyfish;dolphin;seal;turtle|tortoise;lizard;snake;frog;fox;bear;elephant;giraffe;lion;tiger;zebra;monkey;camel;whale',
  plant: '*flower|flowers,blossom,bloom;*tree;*leaf|leaves,foliage;~grass|lawn;~moss;*plant|houseplant;cactus;palm tree|palm;~bamboo;rose;tulip;sunflower;daffodil;bluebell;poppy;lavender;~ivy;mushroom|fungi;~autumn leaves|autumn colours,fall foliage;cherry blossom;~wildflowers;hedge',
  food: '~food|meal,dish;breakfast;lunch;dinner;picnic;barbecue|bbq;pizza;pasta;burger;sandwich;salad;soup;~sushi;~seafood;oysters;~fish and chips;~bread;cake;dessert;~ice cream|gelato;~chocolate;~fruit;~vegetables;cheese;~coffee;~tea;~beer;~wine;cocktail;~street food;~dumplings;~curry;~tapas;pastry|croissant;biscuit|cookie',
  object: 'boat|ship,sailboat,yacht;kayak|canoe;car;bus;train;tram;bicycle|bike;motorbike|motorcycle;plane|aeroplane,airplane;helicopter;camera;phone|smartphone;book|books;map;umbrella;hat;sunglasses;flag;balloon|balloons;kite;guitar;piano;~toys|toy;~lego;teddy bear;clock;bench;sign|signpost;lantern;bottle;glass;~art|artwork,painting;sculpture;~christmas tree;present|gift;tent;surfboard;skateboard;ball|football',
  activity: '~swimming|swim;~hiking|hike,walking;~climbing|bouldering;~running|jogging;~cycling|bike ride;~skiing;~snowboarding;~surfing;~sailing;~kayaking|paddling;~fishing;~camping;~cooking;~eating|dining;~drinking;~dancing;~reading;~playing;~gardening;~shopping;~sightseeing|tourism;~sunbathing;~picnic;~paddleboarding|paddle board;~horse riding;~ice skating;~painting;~sport|sports;~football|soccer;~tennis;~golf;~yoga;~relaxing|resting;~sleeping;~laughing|laughter;~selfie',
  event: '~wedding;~birthday|birthday party;~christmas;~halloween;~easter;~party|celebration;~concert|gig;~festival;~parade;~protest|march,demonstration;~graduation;~funeral;~race|marathon;~match|game;~show|exhibition;~fair|funfair;~fireworks display',
  people: 'portrait|headshot;~group photo|group;*child|kid,kids;*baby|toddler;~family;couple;crowd|crowds;~friends;~team;~costume|fancy dress;~face paint',
}

/** People-related or very generic ideas that are rarely useful as tags on their own. */
const NOISE = new Set(['light', 'water', 'food', 'nature', 'landscape']);

function parse() {
  const entries = [];
  for (const [category, list] of Object.entries(LISTS)) {
    for (const raw of list.split(';')) {
      let text = raw.trim();
      if (!text) continue;
      let kind = 'single';
      if (text.startsWith('*')) {
        kind = 'group';
        text = text.slice(1);
      } else if (text.startsWith('~')) {
        kind = 'mass';
        text = text.slice(1);
      }
      const [name, syn = ''] = text.split('|');
      entries.push({ name: name.trim(), synonyms: syn.split(',').map((s) => s.trim()).filter(Boolean), category, kind, generic: NOISE.has(name.trim()) });
    }
  }
  return entries;
}
export const VOCABULARY = parse();

// --- English number forms ----------------------------------------------------------------

const IRREGULAR = { person: 'people', child: 'children', man: 'men', woman: 'women', mouse: 'mice', goose: 'geese', foot: 'feet', tooth: 'teeth', leaf: 'leaves', knife: 'knives', wolf: 'wolves', loaf: 'loaves', cactus: 'cacti', fungus: 'fungi' };
const INVARIANT = new Set(['sheep', 'deer', 'fish', 'salmon', 'moss', 'grass', 'bamboo', 'series', 'species', 'aircraft', 'hops', 'news']);
const IRREGULAR_BACK = Object.fromEntries(Object.entries(IRREGULAR).map(([s, p]) => [p, s]));

/** Plural of the last word of a phrase. */
export function pluralize(phrase) {
  const words = phrase.split(' ');
  const w = words.pop();
  let p;
  if (INVARIANT.has(w)) p = w;
  else if (IRREGULAR[w]) p = IRREGULAR[w];
  else if (/[^aeiou]y$/.test(w)) p = `${w.slice(0, -1)}ies`;
  else if (/(s|x|z|ch|sh)$/.test(w)) p = `${w}es`;
  else p = `${w}s`;
  return [...words, p].join(' ');
}

export function singularize(phrase) {
  const words = phrase.split(' ');
  const w = words.pop();
  let s;
  if (INVARIANT.has(w)) s = w;
  else if (IRREGULAR_BACK[w]) s = IRREGULAR_BACK[w];
  else if (/ies$/.test(w) && w.length > 4) s = `${w.slice(0, -3)}y`;
  else if (/(ses|xes|zes|ches|shes)$/.test(w)) s = w.slice(0, -2);
  else if (/[^s]s$/.test(w) && w.length > 3) s = w.slice(0, -1);
  else s = w;
  return [...words, s].join(' ');
}

export const normalise = (t) => String(t).toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

// --- The user's naming convention -----------------------------------------------------------

/**
 * Learns how the user writes tags: lower-case or not, word separator, and
 * whether group nouns and single things tend to be plural.
 */
export function learnConvention(tags) {
  const list = tags.filter(Boolean);
  const lower = list.filter((t) => t === t.toLowerCase()).length >= list.length * 0.6;
  const multi = list.filter((t) => /[\s_-]/.test(t));
  const sep = { ' ': 0, '-': 0, _: 0 };
  for (const t of multi) sep[/_/.test(t) ? '_' : /-/.test(t) ? '-' : ' '] += 1;
  const separator = Object.entries(sep).sort((a, b) => b[1] - a[1])[0][0];

  const counts = { group: { plural: 0, singular: 0 }, single: { plural: 0, singular: 0 } };
  const have = new Set(list.map(normalise));
  for (const e of VOCABULARY) {
    if (e.kind === 'mass') continue;
    const s = normalise(e.name);
    const p = pluralize(s);
    if (s === p) continue;
    if (have.has(p)) counts[e.kind].plural += 1;
    else if (have.has(s)) counts[e.kind].singular += 1;
  }
  const plural = (k, fallback) => (counts[k].plural + counts[k].singular === 0 ? fallback : counts[k].plural > counts[k].singular);
  return { lower, separator, groupPlural: plural('group', true), singlePlural: plural('single', false), counts };
}

export function formatTag(entry, convention) {
  let t = normalise(entry.name);
  if (entry.kind === 'group' ? convention.groupPlural : entry.kind === 'single' ? convention.singlePlural : false) t = pluralize(t);
  if (convention.separator !== ' ') t = t.replace(/ /g, convention.separator);
  return convention.lower ? t : t.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Index of the user's tags by every spelling an idea might arrive in.
 * @param tags existing tags (people excluded by the caller)
 */
export function tagIndex(tags) {
  const index = new Map();
  for (const tag of tags) {
    const n = normalise(tag);
    for (const form of [n, singularize(n), pluralize(n)]) if (!index.has(form)) index.set(form, tag);
  }
  return index;
}

/** The user's existing tag for a vocabulary entry, or null. */
export function matchExisting(entry, index) {
  for (const form of [entry.name, ...entry.synonyms]) {
    const n = normalise(form);
    const hit = index.get(n) || index.get(singularize(n)) || index.get(pluralize(n));
    if (hit) return { tag: hit, via: form };
  }
  return null;
}
