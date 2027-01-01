/**
 * Which ingredients a cooking step uses, for the amounts shown under it in Cook Mode.
 *
 * A wrong amount is worse than none, so an ingredient is only shown when the step plainly names it.
 * Anything less certain ("the lemon" when the recipe lists lemon juice, "the achiote water" when it lists water)
 * shows nothing, but still counts as another use, so the amount beside it is marked as the total.
 * Marking is always true, since the list holds one amount for the whole recipe, so any hint of a part marks the step.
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
  under around through without inside top if once before after through first finally also about just still topped instead rather but not will should must left remain`);
const VERBS = words(`add adding stir mix whisk combine toss fold pour place put season sprinkle drizzle brush rub coat cover top
  soak rinse wash drain dry pat boil simmer cook brown sear fry saute grill roast bake toast steam poach heat warm melt soften
  chop slice dice mince grate shred peel cut halve quarter crush mash blend puree beat cream knead spread lay arrange layer
  stuff fill wrap roll dip dredge marinate chill cool rest serve garnish finish squeeze zest strain remove transfer return
  reserve use decorate dissolve bloom sift crack scatter tuck nestle load turn flip include`);
const DESCRIBING = words(`fresh cold hot warm cool room raw cooked uncooked dry dried drained rinsed soaked peeled chopped minced
  sliced diced grated shredded crushed mashed melted softened beaten toasted crumbled torn halved trimmed marinated grilled seared
  browned roasted fried boiled steamed prepared ripe large small medium big whole thin thick thinly finely roughly coarsely freshly
  lightly boneless skinless good plain clean remaining reserved extra half rest`);
/** Cuts of one thing: "lemon slices" is the lemon, "lemon zest" may not be. */
const CUTS = words('slice piece wedge half strip cube chunk ring round');
const MEATS = words('chicken pork beef turkey duck lamb shrimp salmon tuna cod');
const MEAT_CUTS = words(`thigh breast leg wing drumstick shoulder belly chop rib loin tenderloin steak fillet filet butt roast shank
  brisket meat bone in skin on tail quarter tender cutlet`);
/** Cuts that aren't each other: "the chicken breasts" are not the listed chicken thighs. */
const OWN_CUTS = words('thigh breast leg wing drumstick shoulder belly chop rib loin tenderloin steak fillet butt shank brisket tender cutlet roast quarter ground');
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
  english cut center centre creamy crunchy smooth`);
const AMOUNT_WORDS = words(`cup tbsp tsp tablespoon teaspoon lb pound oz ounce g gram kg ml l liter litre clove can pinch splash dash
  handful drop bit little few half third quarter`);
/** Words that say a step takes only part of something. */
const PART = words('remaining reserved reserve reserving keep keeping divide dividing some most splash pinch dash extra portion divided another save saving hold holding handful garnish');
const PART_WITH_OF = words('drizzle squeeze knob dab pat spoonful ladle sprinkle sprinkling dollop swirl glug bit drop clove third quarter part piece slice stick');
/** Things that are also something to do: "salt the water", "flour the board". They count only where they must be a thing. */
const VERB_TOO = words('butter cream flake flour juice oil pepper salt sauce seed sugar water zest bread ice milk stock spice batter glaze skin core pit');
/** What a shortened name may leave out. "The oil" can be olive oil, but "the butter" is never peanut butter. */
const SHORT_ONLY_AS: Record<string, ReadonlySet<string>> = {
  butter: words('dairy'),
  oil: words('olive vegetable canola avocado neutral cooking virgin sunflower corn grapeseed light'),
  milk: words('skim'),
  cream: words('heavy whipping double thickened'),
  flour: words('bread cake wheat white bleached unbleached self rising'),
  sugar: words('white brown granulated caster cane light dark'),
  water: words('tap'),
};
/** "Vanilla" is the vanilla extract, and "parmesan" the parmesan cheese. */
const NAMED_BY_FIRST = words('garlic vanilla parmesan mascarpone mozzarella cheddar feta ricotta gruyere broccoli cauliflower basil mint cilantro parsley sage thyme panko romaine anchovy spinach kale');
const FORMS = words('clove extract cheese floret leaf breadcrumb crumb lettuce fillet sprig stalk');
const NOT_AN_AMOUNT = words('minute min second sec hour hr day f c degree inch cm mm x by to or and at another more side time batch layer piece part equal');
const DETERMINERS = words('a an the your each both it them all');

interface Token { word: string; /** Punctuation between this word and the one before it. */ breakBefore: boolean; /** Only a comma stands there. */ comma: boolean; sentenceStart: boolean }

const NUMBER = /^[\d⅛¼⅓⅜½⅝⅔¾⅞]/;
const NUMBER_WORD = /^(one|two|three|four|five|six|seven|eight|nine|ten|dozen|several|couple)$/;
const isNumber = (word: string) => NUMBER.test(word) || NUMBER_WORD.test(word);

function singular(word: string): string {
  if (/^chil(i|li|ie|lie|e)s?$|^chil(l)?ies$/.test(word)) return 'chile';
  if (word === 'leaves') return 'leaf';
  if (word === 'halves') return 'half';
  if (word === 'filet') return 'fillet';
  if (word === 'filets') return 'fillet';
  if (word.length < 4 || /ss$|us$/.test(word) || !word.endsWith('s')) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(oes|ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
  return word.slice(0, -1);
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const plain = (text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '');
  let end = 0;
  for (const match of plain.matchAll(/[a-z]+|\d+(?:[./]\d+)?|[⅛¼⅓⅜½⅝⅔¾⅞]/g)) {
    const between = plain.slice(end, match.index);
    tokens.push({ word: singular(match[0]), breakBefore: /[^\s-]/.test(between), comma: between.trim() === ',', sentenceStart: end === 0 || /[.!?\n]/.test(between) });
    end = match.index + match[0].length;
  }
  return tokens;
}

/** "green onions, thinly sliced" → green onion; "zest of 1 orange" → orange zest; "butter at room temperature" → butter. */
function nameWords(name: string): string[] {
  const core = (name ?? '').replace(/\([^)]*\)/g, ' ').split(/[,;:–—]| - | (?:for|to taste|plus|at|with|cut (?:into|in|on)|into|from|such|like) /i)[0];
  const list = tokenize(core).map((token) => token.word).filter((word) => !NUMBER.test(word));
  return /^(?:zest|juice|rind|peel)$/.test(list[0]) && list[1] === 'of' ? [...list.slice(2), list[0]] : list;
}

interface Listed { full: string[]; core: string[]; /** "peanut butter" of "natural peanut butter" */ tail: string[] | null; short: string | null; all: Set<string> }

function describe(ingredient: Ingredient): Listed {
  const full = nameWords(ingredient.name);
  const kept = full.filter((word) => !LEFT_OUT.has(word));
  // "hot sauce" is not just any sauce, and "whole cloves" are not cloves of garlic.
  const vague = kept.length === 1 && kept[0] !== 'water' && (GENERAL.has(kept[0]) || AMOUNT_WORDS.has(kept[0]));
  // A name of describing words alone ("thick cut") says nothing to look for.
  if (!kept.length) return { full: [], core: [], tail: null, short: null, all: new Set() };
  const core = vague ? full : kept;
  let short: string | null = null;
  const last = core[core.length - 1];
  // "Salt and pepper" on one line is only itself.
  const pair = core.includes('and') || core.includes('or');
  if (core.length > 1 && !pair) {
    if (MEATS.has(core[0]) && core.slice(1).every((word) => MEAT_CUTS.has(word))) short = core[0];
    else if (FORMS.has(last) && NAMED_BY_FIRST.has(core[core.length - 2])) short = core[core.length - 2];
    else if (MEATS.has(last) || (!GENERAL.has(last) && !CUTS.has(last) && !core.includes('of') && (!VERBS.has(last) || VERB_TOO.has(last))
      && (!SHORT_ONLY_AS[last] || core.slice(0, -1).every((word) => SHORT_ONLY_AS[last].has(word)))
      && !(last === 'onion' && /^(green|spring)$/.test(core[core.length - 2])))) short = last;
  }
  return { full, core, tail: core.length > 2 && !pair && !core.includes('of') ? core.slice(-2) : null, short, all: new Set(tokenize(ingredient.name).map((token) => token.word)) };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((word, i) => word === b[i]);

/** "Salt the cucumbers" and "pepper the steak" use the salt and the pepper as surely as "add the salt" does. */
const seasons = (tokens: Token[], at: number) => /^(salt|pepper)$/.test(tokens[at].word) && tokens[at].sentenceStart
  && /^(the|each|both)$/.test(tokens[at + 1]?.word ?? '') && !/^(rim|pan|board|glass)$/.test(tokens[at + 2]?.word ?? '');

/** Whether a word that is also a verb stands here as a thing: "with salt and pepper", not "salt and pepper the steak". */
function isThing(tokens: Token[], at: number, listed: Listed, others: Listed[]): boolean {
  const after = tokens[at + 1]?.breakBefore ? undefined : tokens[at + 1]?.word;
  const before = tokens[at].breakBefore ? undefined : tokens[at - 1]?.word;
  if (before && before !== 'and' && before !== 'plus') {
    // "Add the achiote water and salt": water made with something on the list is still a thing, so salt is next in that list.
    if (others.some((other) => other !== listed && other.core.includes(before))) return true;
    if (/^(the|your|of|with|some)$/.test(before) || listed.full.includes(before) || AMOUNT_WORDS.has(before) || isNumber(before)) return true;
    if (VERBS.has(before)) return !(after && DETERMINERS.has(after) && after !== 'a' && after !== 'all');
    return ((DESCRIBING.has(before) && !before.endsWith('ly')) || /^(in|into|until|when|once|as)$/.test(before)) && !(after && DETERMINERS.has(after));
  }
  // Next in a list of things: "the chicken, salt and pepper".
  if (tokens[at].sentenceStart || (after && (DETERMINERS.has(after) || isNumber(after) || /^(to|before|generously|lightly|well|if)$/.test(after)))) return false;
  if (after === 'and' || after === 'plus') {
    // "Melt the chocolate, butter and flour the pan" goes on to something to do.
    const next = tokens[at + 2];
    const then = tokens[at + 3]?.breakBefore ? undefined : tokens[at + 3]?.word;
    if (!next || VERBS.has(next.word) || (then && DETERMINERS.has(then))) return false;
    if (!/^(salt|pepper)$/.test(next.word) && !others.some((other) => other.all.has(next.word))) return false;
  }
  let last = at - 1;
  while (last >= 0 && /^(and|plus)$/.test(tokens[last].word) && !tokens[last].sentenceStart) last -= 1;
  if (last < 0) return false;
  const { word } = tokens[last];
  const owners = others.filter((other) => other.all.has(word));
  if (!VERB_TOO.has(word) && !VERBS.has(word)) return owners.length > 0;
  return owners.some((owner) => isThing(tokens, last, owner, [listed, ...others.filter((other) => other !== owner)]));
}

/** Words the step says to do without: "without parmesan, basil or salt", "oil instead of the butter", "don't add salt". */
function leftOutWords(tokens: Token[], ingredients: Listed[]): boolean[] {
  const out = tokens.map(() => false);
  const isListed = (word: string | undefined) => ingredients.some((listed) => listed.all.has(word ?? ''));
  /** Nothing but listed things up to the next comma or full stop. */
  const onlyNames = (at: number): boolean => {
    const { word, breakBefore } = tokens[at] ?? {};
    return word === undefined || Boolean(breakBefore) || ((isListed(word) || DESCRIBING.has(word) || DETERMINERS.has(word) || word === 'and' || word === 'or') && onlyNames(at + 1));
  };
  tokens.forEach(({ word }, i) => {
    const before = tokens[i - 1]?.word;
    const next = tokens[i + 1];
    if (!next) return;
    let from = i + 1;
    // "Fresh, not dried basil" and "do not burn the garlic" still use them; "not salt the mushrooms" is about what to do.
    if (/^(not|never|dont)$/.test(word)) {
      if (/^(add|adding|use|using|include|put)$/.test(next.word)) from = i + 2;
      else if (word !== 'not' || !(next.word === 'the' || (isListed(next.word) && !VERBS.has(next.word) && !DESCRIBING.has(next.word)))
        || DETERMINERS.has(tokens[i + 2]?.word)) return;
    } else if (word === 'no' ? /^(until|is|are)$/.test(before ?? '') || !(isListed(next.word) || (DESCRIBING.has(next.word) && isListed(tokens[i + 2]?.word)))
      : !(/^(without|omit|skip|except|excluding|minus)$/.test(word) || (word === 'of' && (before === 'instead' || (before === 'place' && tokens[i - 2]?.word === 'in')))
        || (word === 'than' && before === 'rather') || (word === 'out' && /^(leave|leaving)$/.test(before ?? '')))) return;
    // "Without burning the garlic" still uses it.
    if (tokens[from]?.word.endsWith('ing') && !isListed(tokens[from].word)) return;
    for (let at = from; at < tokens.length; at += 1) {
      const { word: said, breakBefore, comma } = tokens[at];
      const then = tokens[at + 1]?.breakBefore ? undefined : tokens[at + 1]?.word;
      // A comma goes on with the list, unless something else starts: "without butter, the garlic burns", "skip the salt, butter the pan".
      if (at > from && breakBefore && (!comma || (DETERMINERS.has(said) && !onlyNames(at + 1)) || (said !== 'and' && said !== 'or' && then && DETERMINERS.has(then)))) break;
      if ((VERBS.has(said) && !VERB_TOO.has(said) && !DESCRIBING.has(said)) || /^(until|till|while|when|if|so|in|into|on|onto|over|with|then|for|from|to|as|at|but|before|after)$/.test(said)) break;
      out[at] = true;
    }
  });
  return out;
}

/** Where `phrase` stands in the step as the ingredient itself, not as part of another thing's name. */
function findPlain(tokens: Token[], phrase: string[], listed: Listed, others: Listed[], taken: boolean[], leftOut: boolean[]): number {
  for (let start = 0; start + phrase.length <= tokens.length; start += 1) {
    const end = start + phrase.length;
    if (!phrase.every((word, i) => tokens[start + i].word === word && !taken[start + i] && !leftOut[start + i] && (i === 0 || !tokens[start + i].breakBefore))) continue;
    const before = tokens[start].breakBefore ? undefined : tokens[start - 1]?.word;
    const next = tokens[end];
    const after = !next || next.breakBefore ? undefined : next.word;
    const namesOther = (word: string) => word !== 'and' && word !== 'or' && !listed.all.has(word) && others.some((other) => other.core.includes(word));
    const beforeFits = before === undefined || listed.full.includes(before)
      || (!namesOther(before) && (LINKING.has(before) || VERBS.has(before) || DESCRIBING.has(before) || AMOUNT_WORDS.has(before) || isNumber(before)));
    const afterFits = after === undefined || LINKING.has(after) || isNumber(after) || CUTS.has(after) || /(ly|wise)$/.test(after)
      || (after === 'juice' && /\bjuic/.test([...listed.all].join(' '))) || (MEATS.has(phrase[0]) && MEAT_CUTS.has(after));
    if (!beforeFits || !afterFits) continue;
    if (MEATS.has(phrase[0]) && after && OWN_CUTS.has(after) && !listed.all.has(after) && [...listed.all].some((word) => OWN_CUTS.has(word))) continue;
    if (phrase.length === 1) {
      const [word] = phrase;
      if ((VERB_TOO.has(word) || VERBS.has(word)) && !seasons(tokens, start) && !isThing(tokens, start, listed, others)) continue;
      if (AMOUNT_WORDS.has(word) && (after === 'of' || (before && isNumber(before)))) continue;
      if (word === 'water' && !plainWater(tokens, listed)) continue;
    }
    // "Heat the brown sugar until the sugar melts" says the same sugar twice; "rice flour, flour and salt" is a list.
    const spokenFor = phrase.length === 1 && tokens.some((token, i) => i < start && taken[i] && token.word === phrase[0]);
    if (spokenFor && !tokens[start].breakBefore && before !== 'and' && before !== 'plus') continue;
    return start;
  }
  return -1;
}

/** Only the water of the list: not a pot of water, or water to rinse, steam or seal with. */
function plainWater(tokens: Token[], listed: Listed): boolean {
  // "Soak the achiote seeds in the water" is the listed water, unless it's poured off after.
  const soaks = tokens.some(({ word }, i) => word === 'in' && tokens[i + 1]?.word === 'the' && tokens[i + 2]?.word === 'water')
    && !tokens.some(({ word }) => /^(drain|discard|throw|pour|rinse)$/.test(word));
  if (soaks) tokens = tokens.filter(({ word }) => word !== 'soak');
  if (tokens.some(({ word }) => /^(rinse|rinsing|drain|run|wash|soak|pot|kettle|wok|steamer|pasta|noodle|ice|bath|fill|submerge|poach|dip|finger|seal|steam|blanch|cover)$/.test(word))) return false;
  return tokens.every((token, i) => token.word !== 'water' || token.breakBefore
    || (i > 0 && (/^(the|and|add|pour|stir|whisk|mix)$/.test(tokens[i - 1].word) || listed.full.includes(tokens[i - 1].word))));
}

/** "Half the oil", "2 tablespoons of the butter", "reserve some for the top": somewhere this step takes only part. */
function takesPart(tokens: Token[]): boolean {
  return tokens.some(({ word, breakBefore }, i) => {
    const before = breakBefore ? undefined : tokens[i - 1]?.word;
    const after = tokens[i + 1]?.word;
    if (PART.has(word)) return true;
    if (/^(third|quarter)$/.test(word) && /^(a|one|two|three)$/.test(before ?? '')) return true;
    if (PART_WITH_OF.has(word)) return after === 'of';
    if (word === 'half') return before !== 'in';
    if (word === 'rest') return before === 'the';
    if (/^(few|more|little)$/.test(word)) return !/^(minute|second|hour|longer)$/.test(after ?? '') && !/^(minute|second|hour)$/.test(before ?? '');
    // "Beat 2 eggs", but not "2 minutes", "350°F" or "a 9-inch pan".
    if (isNumber(word)) return Boolean(after) && !tokens[i + 1].breakBefore && !NUMBER.test(after!) && !NOT_AN_AMOUNT.has(after!);
    return AMOUNT_WORDS.has(word) && !/^(can|clove|third|quarter|drop|bit)$/.test(word);
  });
}

export function ingredientsByStep(steps: StepSource[], hasAmount: (ingredient: Ingredient) => boolean): StepIngredient[][] {
  const tokens = steps.map((source) => tokenize(source.step));
  const described = new Map<Ingredient, Listed>();
  const listedOf = (ingredient: Ingredient) => {
    if (!described.has(ingredient)) described.set(ingredient, describe(ingredient));
    return described.get(ingredient)!;
  };

  /** The ingredients each step plainly names. */
  const plain = steps.map(({ ingredients }, stepIndex) => {
    const found = new Set<Ingredient>();
    const taken = tokens[stepIndex].map(() => false);
    const leftOut = leftOutWords(tokens[stepIndex], ingredients.map(listedOf));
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
        const start = findPlain(tokens[stepIndex], phrase!, listed, ingredients.filter((other) => other !== ingredient).map(listedOf), taken, leftOut);
        if (start < 0) continue;
        found.add(ingredient);
        phrase!.forEach((_, i) => { taken[start + i] = true; });
      }
    };
    look((listed) => listed.full);
    look((listed) => listed.core);
    look((listed) => (listed.tail && ingredients.map(listedOf).every((other) => other === listed || !same(other.core.slice(-2), listed.tail!)) ? listed.tail : null));
    look((listed) => {
      if (!listed.short) return null;
      const rivals = ingredients.map(listedOf).filter((other) => other !== listed && other.core.includes(listed.short!)
        && !(listed.short === 'onion' && /^(green|spring)$/.test(other.core[other.core.length - 2]))
        && !(MEATS.has(listed.short!) && NOT_MEAT.has(other.core[other.core.length - 1])));
      return rivals.length ? null : [listed.short];
    });
    return found;
  });

  // "Whisk all the dry ingredients" and "blend everything" use more of the list than they name.
  const usesEverything = tokens.map((step) => step.some(({ word }) => word === 'ingredient' || word === 'everything'));
  const part = tokens.map(takesPart);

  /** The step might use it, though not plainly enough to show. */
  const maybe = (ingredient: Ingredient, stepIndex: number) => {
    if (steps[stepIndex].ingredients.includes(ingredient) && plain[stepIndex].has(ingredient)) return true;
    const { core } = listedOf(ingredient);
    const own = core.filter((word) => !GENERAL.has(word) && word !== 'and' && word !== 'or');
    const telling = own.length ? own : core;
    const elsewhere = !steps[stepIndex].ingredients.includes(ingredient);
    // Another part of the recipe that lists its own is talking about that one.
    if (elsewhere && steps[stepIndex].ingredients.some((other) => listedOf(other).core.some((word) => telling.includes(word)))) return false;
    const others = steps[stepIndex].ingredients.filter((other) => other !== ingredient && plain[stepIndex].has(other)).map(listedOf);
    return tokens[stepIndex].some((token) => telling.includes(token.word)
      && !others.some((other) => other.core.includes(token.word)));
  };

  return steps.map(({ ingredients }, stepIndex) => ingredients.flatMap((ingredient) => {
    if (!plain[stepIndex].has(ingredient) || !hasAmount(ingredient)) return [];
    const usedElsewhere = steps.some((_, other) => other !== stepIndex && (maybe(ingredient, other) || (usesEverything[other] && steps[other].ingredients.includes(ingredient))));
    const divided = /\bdivided\b/i.test(`${ingredient.name} ${ingredient.notes ?? ''}`);
    return [{ ingredient, isTotal: usedElsewhere || divided || part[stepIndex] }];
  }));
}

/** Whether a step says an amount that scaling doesn't change: "add 2 cups", but not "rest 15 minutes" or "at 300°F". */
export const statesAmount = (step: string) => tokenize(step).some(({ word }, i, all) => {
  const after = all[i + 1];
  return isNumber(word) && after !== undefined && !after.breakBefore && !isNumber(after.word) && !NOT_AN_AMOUNT.has(after.word);
});

/**
 * Names of the ingredients no step mentions at all, such as salt "to taste" that the steps forgot. A list beside the steps
 * that left them out would look complete and not be. Nothing when a step says to use everything.
 */
export function unmentionedIngredients(steps: StepSource[], ingredients: Ingredient[]): string[] {
  const tokens = steps.map(({ step }) => tokenize(step));
  const said = new Set(tokens.flat().map(({ word }) => word));
  if (said.has('ingredient') || said.has('everything')) return [];
  const ownWords = (core: string[]) => core.filter((word) => !GENERAL.has(word) && word !== 'and' && word !== 'or');
  const listed = ingredients.map((ingredient) => describe(ingredient).core);
  const names = ingredients.filter((_, index) => {
    const core = listed[index];
    const own = ownWords(core);
    if (core.length === 0 || (own.length ? own : core).some((word) => said.has(word))) return false;
    // "Garlic, pepper and chiles" may well be the black pepper, so saying the steps leave it out would be wrong.
    // "Soy sauce" says nothing about the fish sauce.
    const others = new Set(listed.flatMap((other, i) => i === index ? [] : ownWords(other)));
    return !tokens.some((step) => step.some((token, i) => core.includes(token.word) && GENERAL.has(token.word)
      && !(i > 0 && !token.breakBefore && others.has(step[i - 1].word))));
  }).map(({ name }) => (name ?? '').replace(/\([^)]*\)/g, ' ').split(/[,;:–—]| - | to taste/i)[0].replace(/\s+/g, ' ').trim());
  return names.filter((name, index) => name && names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === index);
}

/** "salt", "salt and pepper", "salt, pepper, oil and 4 more". */
export const shortList = (names: string[], joining: 'and' | 'or' = 'and') => {
  const shown = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} ${joining} ${shown[shown.length - 1]}` : shown[0] ?? '';
};
