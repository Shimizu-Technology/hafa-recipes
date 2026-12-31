/**
 * Which ingredients a cooking step uses, for the amounts shown under it in Cook Mode.
 *
 * A wrong amount is worse than none, so an ingredient is only shown when the step plainly names it.
 * Anything less certain ("the lemon" when the recipe lists lemon juice, "the achiote water" when it lists water)
 * shows nothing, but still counts as another use, so the amount beside it is marked as the total.
 */
import type { Ingredient } from '@/types/recipe';

export interface StepIngredient {
  ingredient: Ingredient;
  /** The amount covers more than this step. */
  isTotal: boolean;
}

export interface StepSource {
  step: string;
  /** The ingredients listed with this step's part of the recipe. */
  ingredients: Ingredient[];
}

const words = (list: string) => new Set(list.trim().split(/\s+/));

/** Words that can stand right before or after an ingredient without changing what it is. */
const LINKING = words(`a an the and or with in into on onto over of for to from by at as until then your this that these those
  all both each any some more plus while when if so is are has have it them together evenly well aside again back along
  under around through without inside top if once before after through first finally also about just still`);
const VERBS = words(`add adding stir mix whisk combine toss fold pour place put season sprinkle drizzle brush rub coat cover top
  soak rinse wash drain dry pat boil simmer cook brown sear fry saute grill roast bake toast steam poach heat warm melt soften
  chop slice dice mince grate shred peel cut halve quarter crush mash blend puree beat cream knead spread lay arrange layer
  stuff fill wrap roll dip dredge marinate chill cool rest serve garnish finish squeeze zest strain remove transfer return
  reserve use dissolve bloom sift crack scatter tuck nestle load turn flip include`);
const DESCRIBING = words(`fresh cold hot warm cool room raw cooked uncooked dry dried drained rinsed soaked peeled chopped minced
  sliced diced grated shredded crushed mashed melted softened beaten toasted crumbled torn halved trimmed marinated grilled seared
  browned roasted fried boiled steamed prepared ripe large small medium big whole thin thick thinly finely roughly coarsely freshly
  lightly boneless skinless good plain clean remaining reserved extra half rest`);
/** Cuts of one thing: "lemon slices" is the lemon, "lemon zest" may not be. */
const CUTS = words('slice piece wedge half strip cube chunk ring round');
const MEATS = words('chicken pork beef turkey duck lamb shrimp salmon tuna cod');
const MEAT_CUTS = words(`thigh breast leg wing drumstick shoulder belly chop rib loin tenderloin steak fillet filet butt roast shank
  brisket meat bone in skin on tail quarter tender cutlet`);
/** Made from a meat, but never what a step means by it: "the chicken" isn't the chicken broth. */
const NOT_MEAT = words('broth stock bouillon base powder fat seasoning soup gravy sauce paste dripping');
/** Too general to mean one listed ingredient by themselves: "the sauce" is usually the one being made. */
const GENERAL = words(`sauce juice powder paste mix mixture leaf seasoning dressing filling dough batter liquid zest extract stick
  seed syrup sheet wrapper pepper spice herb topping ingredient cube bean meat glaze marinade rub base puree blend half flake white yolk
  crumb soup water piece size temperature`);
/** Describe the ingredient in the list but are often left out of the step. */
const LEFT_OUT = words(`fresh freshly ripe raw large small medium big extra jumbo thin thick boneless skinless bone in skin on kosher
  sea fine coarse flaky unsalted salted organic chopped minced sliced diced grated shredded crushed peeled ground cracked finely
  roughly thinly whole cooked dried toasted packed melted softened cold warm hot cup plain good quality all purpose low sodium
  english`);
const AMOUNT_WORDS = words(`cup tbsp tsp tablespoon teaspoon lb pound oz ounce g gram kg ml l liter litre clove can pinch splash dash
  handful drop bit little few half third quarter`);
const PART_OF = words('half third quarter remaining rest reserved reserve some little splash pinch dash bit few more extra portion divided another');
/** Kitchen verbs too: "Butter a pan and lightly flour the sides" is not a step for the butter and flour in the list. */
const VERB_TOO = words('butter cream flake flour juice oil pepper salt sauce seed sugar water zest');
const ACTS_ON = words('a an the your each both it them all generously lightly well');

interface Token { word: string; /** Punctuation between this word and the one before it. */ breakBefore: boolean; sentenceStart: boolean }

const NUMBER = /^[\d⅛¼⅓⅜½⅝⅔¾⅞]/;

function singular(word: string): string {
  if (/^chil(i|li|ie|lie|e)s?$|^chil(l)?ies$/.test(word)) return 'chile';
  if (word === 'leaves') return 'leaf';
  if (word === 'halves') return 'half';
  if (word.length < 4 || /ss$|us$/.test(word) || !word.endsWith('s')) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(oes|ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
  return word.slice(0, -1);
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const plain = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '');
  let end = 0;
  for (const match of plain.matchAll(/[a-z]+|\d+(?:[./]\d+)?|[⅛¼⅓⅜½⅝⅔¾⅞]/g)) {
    const between = plain.slice(end, match.index);
    tokens.push({ word: singular(match[0]), breakBefore: /[^\s-]/.test(between), sentenceStart: end === 0 || /[.!?\n]/.test(between) });
    end = match.index + match[0].length;
  }
  return tokens;
}

/** "green onions, thinly sliced" → green onion; "zest of 1 orange" → orange zest; "butter at room temperature" → butter. */
function nameWords(name: string): string[] {
  const core = name.replace(/\([^)]*\)/g, ' ').split(/[,;:–—]| - | (?:for|to taste|plus|at|with|cut|into|from|such|like) /i)[0];
  const list = tokenize(core).map((token) => token.word).filter((word) => !NUMBER.test(word));
  return /^(?:zest|juice|rind|peel)$/.test(list[0]) && list[1] === 'of' ? [...list.slice(2), list[0]] : list;
}

interface Listed { full: string[]; core: string[]; short: string | null; all: Set<string> }

function describe(ingredient: Ingredient): Listed {
  const full = nameWords(ingredient.name);
  const kept = full.filter((word) => !LEFT_OUT.has(word));
  // "hot sauce" is not just any sauce, and "whole cloves" are not cloves of garlic.
  const vague = kept.length === 1 && kept[0] !== 'water' && (GENERAL.has(kept[0]) || AMOUNT_WORDS.has(kept[0]));
  const core = kept.length && !vague ? kept : full;
  let short: string | null = null;
  const last = core[core.length - 1];
  if (core.length > 1) {
    if (MEATS.has(core[0]) && core.slice(1).every((word) => MEAT_CUTS.has(word))) short = core[0];
    else if (MEATS.has(last) || (!GENERAL.has(last) && !core.includes('of') && !(last === 'onion' && /^(green|spring)$/.test(core[core.length - 2])))) short = last;
  }
  return { full, core, short, all: new Set(tokenize(ingredient.name).map((token) => token.word)) };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((word, i) => word === b[i]);

/** Where `phrase` stands in the step as the ingredient itself, not as part of another thing's name. */
function findPlain(tokens: Token[], phrase: string[], listed: Listed, others: Listed[], taken: boolean[]): number {
  for (let start = 0; start + phrase.length <= tokens.length; start += 1) {
    const end = start + phrase.length;
    if (!phrase.every((word, i) => tokens[start + i].word === word && !taken[start + i] && (i === 0 || !tokens[start + i].breakBefore))) continue;
    const before = tokens[start].breakBefore ? undefined : tokens[start - 1]?.word;
    const next = tokens[end];
    const after = !next || next.breakBefore ? undefined : next.word;
    const namesOther = (word: string) => !listed.all.has(word) && others.some((other) => other.core.includes(word));
    const beforeFits = before === undefined || listed.full.includes(before)
      || (!namesOther(before) && (LINKING.has(before) || VERBS.has(before) || DESCRIBING.has(before) || AMOUNT_WORDS.has(before) || NUMBER.test(before)));
    const afterFits = after === undefined || LINKING.has(after) || CUTS.has(after) || /(ly|wise)$/.test(after)
      || (after === 'juice' && /\bjuic/.test([...listed.all].join(' '))) || (MEATS.has(phrase[0]) && MEAT_CUTS.has(after));
    if (!beforeFits || !afterFits) continue;
    if (phrase.length === 1) {
      const [word] = phrase;
      if (VERB_TOO.has(word) && (tokens[start].sentenceStart || (after && ACTS_ON.has(after)) || (before && /ly$|^then$/.test(before)))) continue;
      if (AMOUNT_WORDS.has(word) && (after === 'of' || (before && NUMBER.test(before)))) continue;
      if (word === 'water' && !plainWater(tokens, listed)) continue;
    }
    // "Heat the brown sugar until the sugar melts" says the same sugar twice; "rice flour, flour and salt" is a list.
    const spokenFor = tokens.findIndex((token, i) => i < start && taken[i] && token.word === phrase[phrase.length - 1]);
    if (spokenFor >= 0 && !tokens[start].breakBefore && before !== 'and' && before !== 'plus') continue;
    return start;
  }
  return -1;
}

/** Only "the water" of the list: not a pot of water, or water to rinse and soak in. */
function plainWater(tokens: Token[], listed: Listed): boolean {
  if (tokens.some((token) => /^(rinse|rinsing|drain|run|wash|soak|pot|pasta|ice|bath)$/.test(token.word))) return false;
  return tokens.every((token, i) => token.word !== 'water' || token.breakBefore
    || (i > 0 && (/^(the|and|of)$/.test(tokens[i - 1].word) || listed.full.includes(tokens[i - 1].word))));
}

/** "half the oil", "2 tablespoons of the butter", "the rest of the rice": this step takes only part. */
function takesPart(tokens: Token[], start: number, named: ReadonlySet<string>): boolean {
  for (let i = start - 1; i >= Math.max(0, start - 5); i -= 1) {
    if (PART_OF.has(tokens[i].word) || AMOUNT_WORDS.has(tokens[i].word) || NUMBER.test(tokens[i].word)) return true;
    if (tokens[i + 1].word === 'of' && /^(drizzle|squeeze|knob|dab|spoonful|ladle|sprinkle|sprinkling|dollop|swirl|glug)$/.test(tokens[i].word)) return true;
    if (tokens[i].breakBefore) break;
  }
  // "Half of the butter, garlic and thyme": back over the list, as long as nothing else is said in between.
  for (let i = start - 1; i >= 0 && !tokens[i + 1].sentenceStart; i -= 1) {
    if (/^(half|remaining|rest|most|some)$/.test(tokens[i].word)) return true;
    if (!/^(the|and|of|plus)$/.test(tokens[i].word) && !named.has(tokens[i].word)) break;
  }
  // "The oil, reserving 2 tablespoons", but not "cook the spaghetti and save a cup of pasta water".
  for (let i = start + 1; i < tokens.length && !tokens[i].sentenceStart; i += 1) {
    if (/^(reserve|reserving|save|saving|hold|holding)$/.test(tokens[i].word)) return !tokens.slice(i + 1, i + 5).some(({ word }) => word === 'of');
  }
  return false;
}

export function ingredientsByStep(steps: StepSource[], hasAmount: (ingredient: Ingredient) => boolean): StepIngredient[][] {
  const tokens = steps.map((source) => tokenize(source.step));
  const described = new Map<Ingredient, Listed>();
  const listedOf = (ingredient: Ingredient) => {
    if (!described.has(ingredient)) described.set(ingredient, describe(ingredient));
    return described.get(ingredient)!;
  };

  /** Plain mentions in one step: ingredient → where it stands. */
  const plain = steps.map(({ ingredients }, stepIndex) => {
    const found = new Map<Ingredient, number>();
    const taken = tokens[stepIndex].map(() => false);
    const look = (phraseOf: (listed: Listed) => string[] | null) => {
      // Longest names first, so "green onions" is spoken for before "onion" is looked up.
      const candidates = ingredients.map((ingredient) => ({ ingredient, listed: listedOf(ingredient), phrase: phraseOf(listedOf(ingredient)) }))
        .filter((candidate) => candidate.phrase?.length).sort((a, b) => b.phrase!.length - a.phrase!.length);
      for (const { ingredient, listed, phrase } of candidates) {
        if (found.has(ingredient)) continue;
        // Two listed ingredients the step could mean: show neither.
        if (ingredients.some((other) => {
          const { full, core, short } = listedOf(other);
          return other !== ingredient && !found.has(other) && (same(full, phrase!) || same(core, phrase!) || (short !== null && same([short], phrase!)));
        })) continue;
        const start = findPlain(tokens[stepIndex], phrase!, listed, ingredients.filter((other) => other !== ingredient).map(listedOf), taken);
        if (start < 0) continue;
        found.set(ingredient, start);
        phrase!.forEach((_, i) => { taken[start + i] = true; });
      }
    };
    look((listed) => listed.full);
    look((listed) => listed.core);
    look((listed) => {
      if (!listed.short) return null;
      const rivals = ingredients.map(listedOf).filter((other) => other !== listed && other.core.includes(listed.short!)
        && !(MEATS.has(listed.short!) && NOT_MEAT.has(other.core[other.core.length - 1])));
      return rivals.length ? null : [listed.short];
    });
    return found;
  });

  // "Whisk all ingredients" uses the whole list. "Blend everything" does too, unless earlier steps already named some of it.
  const usesEverything = tokens.map((step, stepIndex) => step.some((token, i) => {
    const earlier = step.slice(Math.max(0, i - 3), i).map(({ word }) => word);
    return token.word === 'ingredient' ? earlier.includes('all') && !/\b(remaining|dry|wet|other)\b/.test(earlier.join(' '))
      : token.word === 'everything' && plain.slice(0, stepIndex).every((found) => found.size === 0);
  }));

  /** The step might use it, though not plainly enough to show. */
  const maybe = (ingredient: Ingredient, stepIndex: number) => {
    if (steps[stepIndex].ingredients.includes(ingredient) && plain[stepIndex].has(ingredient)) return true;
    const { core } = listedOf(ingredient);
    const own = core.filter((word) => !GENERAL.has(word));
    const telling = own.length ? own : core;
    const elsewhere = !steps[stepIndex].ingredients.includes(ingredient);
    // Another part of the recipe that lists its own is talking about that one.
    if (elsewhere && steps[stepIndex].ingredients.some((other) => listedOf(other).core.some((word) => telling.includes(word)))) return false;
    const others = steps[stepIndex].ingredients.filter((other) => other !== ingredient && plain[stepIndex].has(other)).map(listedOf);
    return tokens[stepIndex].some((token) => telling.includes(token.word)
      && !others.some((other) => other.core.includes(token.word)));
  };

  const named = new Set(steps.flatMap(({ ingredients }) => ingredients.flatMap((ingredient) => [...listedOf(ingredient).all])));
  return steps.map(({ ingredients }, stepIndex) => ingredients.flatMap((ingredient) => {
    const start = plain[stepIndex].get(ingredient);
    if (start === undefined || !hasAmount(ingredient)) return [];
    const usedElsewhere = steps.some((_, other) => other !== stepIndex && (maybe(ingredient, other) || (usesEverything[other] && steps[other].ingredients.includes(ingredient))));
    const divided = /\bdivided\b/i.test(`${ingredient.name} ${ingredient.notes ?? ''}`);
    return [{ ingredient, isTotal: usedElsewhere || divided || takesPart(tokens[stepIndex], start, named) }];
  }));
}
