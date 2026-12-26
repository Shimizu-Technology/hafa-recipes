import type { Voice } from "./labor";
import type { Bootstrap, Child } from "./models";
import { babyDoctorSaved, deliveryListed, savedContacts, savedPeople } from "./contacts";

/**
 * Today's "This week" card before the birth, and the hiding of Today's cards.
 *
 * Each line that states a fact names where it came from, and was checked against that page on 2026-11-15. The
 * to-dos are practical, not medical: none of them activates a schedule or a reminder, and each one opens the
 * place in the app where she'd do it.
 */
export interface Source { name: string; url: string }
export interface Sourced { text: string; source: Source }
export type TodoLink = "bag" | "question" | "baby_doctor" | "delivery";
export interface Todo { id: string; label: string; link: TodoLink }

export const sources = {
  thirdTrimester: { name: "MedlinePlus", url: "https://medlineplus.gov/ency/patientinstructions/000558.htm" },
  carSeat: { name: "AAP, HealthyChildren.org", url: "https://www.healthychildren.org/English/safety-prevention/on-the-go/Pages/Car-Safety-Seats-Information-for-Families.aspx" },
} satisfies Record<string, Source>;

const everyTwoWeeks: Sourced = { text: "Visits usually come every 2 weeks until week 36.", source: sources.thirdTrimester };
const weekly: Sourced = { text: "From week 36, visits are usually every week.", source: sources.thirdTrimester };
const rearFacing: Sourced = { text: "Babies ride rear-facing from their first ride home. A certified car seat technician can check how it’s installed.", source: sources.carSeat };

/**
 * The lines and to-dos that speak to the pregnant person, in whoever's words fit (see `Voice`): "your" on hers, her
 * name on her partner's, everyday words until the family has said. Only the person addressed changes.
 */
const words = (voice: Voice) => {
  const name = typeof voice === "object" ? voice.name : "", mine = voice === "mine", them = (own: string, named: string, plain: string) => mine ? own : name ? named : plain;
  const strepTest: Sourced = { source: sources.thirdTrimester, text: them("A few weeks before your due date, your provider checks for group B strep. You can ask when yours is.",
    `A few weeks before ${name}’s due date, ${name}’s provider checks for group B strep. You can ask when it is.`,
    "A few weeks before the due date, the provider checks for group B strep. You can ask when it is.") };
  const todo = {
    startBag: { id: "bag", label: them("Start your hospital bag list", "Start the hospital bag list", "Start the hospital bag list"), link: "bag" },
    packBag: { id: "bag", label: them("Pack your hospital bag, and the car seat", "Pack the hospital bag, and the car seat", "Pack the hospital bag, and the car seat"), link: "bag" },
    finishBag: { id: "bag", label: them("Finish packing your bag", "Finish packing the bag", "Finish packing the bag"), link: "bag" },
    bagReady: { id: "bag", label: them("Keep your bag by the door", "Keep the bag by the door", "Keep the bag by the door"), link: "bag" },
    babyDoctor: { id: "baby_doctor", label: "Choose your baby’s doctor", link: "baby_doctor" },
    delivery: { id: "delivery", label: them("Save where you’ll deliver", `Save where ${name} will deliver`, "Save where the baby will be born"), link: "delivery" },
    questions: { id: "question", label: them("Write down questions for your next visit", `Write down questions for ${name}’s next visit`, "Write down questions for the next visit"), link: "question" },
    whenToCall: { id: "question", label: them("Ask your provider when to call or come in once contractions start", `Ask ${name}’s provider when to call or come in once contractions start`,
      "Ask the provider when to call or come in once contractions start"), link: "question" },
  } satisfies Record<string, Todo>;
  return { strepTest, todo };
};

/** From week 28, when a bag and visits every two weeks start to matter. Nothing before that, and nothing past 42. */
export function weekPlan(week: number, voice: Voice = "mine"): { expect: Sourced[]; prepare: Todo[] } | null {
  if (week < 28 || week > 42) return null;
  const { strepTest, todo } = words(voice);
  if (week <= 31) return { expect: [everyTwoWeeks], prepare: [todo.startBag, todo.babyDoctor, todo.questions] };
  if (week <= 33) return { expect: [everyTwoWeeks, rearFacing], prepare: [todo.packBag, todo.babyDoctor, todo.delivery, todo.questions] };
  if (week <= 35) return { expect: [everyTwoWeeks, strepTest, rearFacing], prepare: [todo.packBag, todo.delivery, todo.babyDoctor, todo.questions] };
  if (week <= 37) return { expect: [weekly, strepTest], prepare: [todo.finishBag, todo.whenToCall, todo.delivery, todo.babyDoctor] };
  return { expect: [weekly], prepare: [todo.bagReady, todo.questions, todo.delivery, todo.babyDoctor] };
}

/** Day 1 is the day she was born, as AAP counts "days 1 and 2". */
export function dayOfLife(birthDate: string, today: Date) {
  const [y, m, d] = birthDate.split("-").map(Number);
  if (!y || !m || !d) return null;
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(y, m - 1, d).getTime()) / 86_400_000);
  return days >= 0 ? days + 1 : null;
}

/** Opens what's common on the age page, before any line. */
export const typicalNote = "Typical ranges, not a check on your baby. Every baby is different, and your logs may not have everything.";

/** A to-do she's already done shows as done, from what the app already knows. The bag says how far she's got. */
export function todoDone(item: Todo, bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined, child: Pick<Child, "details">) {
  if (item.link === "baby_doctor") return babyDoctorSaved(child);
  // With the list, the entry standing for where she delivers, by name; before it, the older delivery number.
  if (item.link === "delivery") return savedPeople(bootstrap) ? deliveryListed(bootstrap) : !!savedContacts(bootstrap)?.delivery?.phone;
  return false;
}

/**
 * A baby's "Welcome" card after the birth is hidden by its own key, `welcome:<child id>`, as is the add-photos tile,
 * `photos:<child id>`. The age card is one choice for every child, as "Day N" was: `day_of_life`, saved by builds that
 * had that card, still hides it, since she chose not to have the age lines on Today. Showing it again clears both.
 */
export type TodayCard = "this_week" | "age_card" | "day_of_life" | `welcome:${string}` | `photos:${string}`;
export const hiddenOnToday = (hidden: readonly string[] | undefined, card: TodayCard) =>
  !!hidden?.includes(card) || (card === "age_card" && !!hidden?.includes("day_of_life"));
export const withHidden = (hidden: readonly string[] | undefined, card: TodayCard, hide: boolean) =>
  hide ? [...new Set([...(hidden ?? []), card])] : (hidden ?? []).filter((one) => one !== card && !(card === "age_card" && one === "day_of_life"));
