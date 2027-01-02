/** Agent-reviewed 2026-11-07 for private family use by Leon’s decision.
 * Not clinician-reviewed. Public/paid release needs clinician review and WHO permission.
 * See medical/AGENT_REVIEW_2026-11-07.md for item verdicts and current sources.
 */
export const cdcWarningSignsUrl = "https://www.cdc.gov/hearher/maternal-warning-signs/index.html";
export const cdcWarningSignsSource = "CDC, Hear Her: Urgent Maternal Warning Signs";
/** CDC, Hear Her; rechecked live 2026-11-07. */
export const cdcWarningSignsLine = "Urgent maternal warning signs, during pregnancy and in the year after delivery.";

/** CDC wording retained alongside agent-reviewed E1/E3. */
export const cdcMovementOpening = "Urgent maternal warning signs, during pregnancy and in the year after delivery. Seek medical care immediately if you experience any signs or symptoms that are listed below.";
export const cdcMovementSign = "Baby's movement stopping or slowing during pregnancy";
export const cdcMovementDetail = "You feel that your baby has stopped moving or your baby is moving less than before. There is no specific number of movements that is considered normal. A change in your baby's movement is what is important.";

/** Reviewed F3/F4. No timing rule or “okay” result. Unknown week retains the preterm warning. */
const pretermSigns = "regular or frequent contractions or tightening, often painless; mild abdominal cramps with or without diarrhea; watery, bloody or mucus discharge, or more discharge; pelvic or lower belly pressure; a constant low, dull backache;";
/**
 * The same guidance in whoever's words fit: hers ("you"), her partner's (her by name, never a guessed pronoun), or
 * everyday ones while the family hasn't said who's expecting. Only the person addressed changes, never the advice.
 */
export function contractionGuidance(pregnancyWeek: number | undefined, voice: "mine" | "neutral" | { name: string } = "mine"): string {
  const preterm = pregnancyWeek === undefined || pregnancyWeek < 37;
  if (typeof voice === "object") {
    const name = voice.name;
    return preterm
      ? `Before 37 weeks, don’t wait if ${name} has any signs of preterm labor. Call ${name}’s care team right away or go to the hospital. Signs include ${pretermSigns} or ${name}’s water breaking with a gush or trickle.`
      : `${unsureLine(voice)} Go to the hospital if ${name}’s water breaks without contractions, there’s heavy bleeding or constant severe pain, or the baby moves less.`;
  }
  if (voice === "neutral") return preterm
    ? `Before 37 weeks, don’t wait if there are any signs of preterm labor. Call the care team right away or go to the hospital. Signs include ${pretermSigns} or the water breaking with a gush or trickle.`
    : `${unsureLine(voice)} Go to the hospital if the water breaks without contractions, there’s heavy bleeding or constant severe pain, or the baby moves less.`;
  return preterm
    ? `Before 37 weeks, don’t wait if you have any signs of preterm labor. Call your care team right away or go to the hospital. Signs include ${pretermSigns} or your water breaking with a gush or trickle.`
    : `${unsureLine(voice)} Go to the hospital if your water breaks without contractions, you bleed heavily, have constant severe pain, or your baby moves less.`;
}
/** The full-term guidance's first line, said again beside her rule and her numbers, so they never stand alone. */
export function unsureLine(voice: "mine" | "neutral" | { name: string } = "mine") {
  if (typeof voice === "object") return `If labor might have started and you aren’t sure, call ${voice.name}’s care team.`;
  return voice === "neutral" ? "If labor might have started and you aren’t sure, call the care team." : "If you think you’re in labor or aren’t sure, call your care team.";
}
/**
 * `contractionGuidance` laid out to read at a glance, for the contraction timer: the same words, as a short lead (what to
 * do) and the signs as a list. Nothing is added, dropped or softened: every sign is the reviewed one, word for word (a test
 * holds each phrase against the sentence form). Always shown, never behind a tap.
 */
export function contractionGuidanceList(pregnancyWeek: number | undefined, voice: "mine" | "neutral" | { name: string } = "mine"): { lead: string; listLead: string; items: string[] } {
  const preterm = pregnancyWeek === undefined || pregnancyWeek < 37, who = typeof voice === "object" ? voice.name : undefined;
  if (preterm) {
    const signs = pretermSigns.replace(/;$/, "").split("; ").map((sign) => sign[0].toUpperCase() + sign.slice(1));
    const water = who ? `${who}’s water breaking with a gush or trickle` : voice === "neutral" ? "The water breaking with a gush or trickle" : "Your water breaking with a gush or trickle";
    return {
      lead: who ? `Before 37 weeks, don’t wait if ${who} has any signs of preterm labor. Call ${who}’s care team right away or go to the hospital.`
        : voice === "neutral" ? "Before 37 weeks, don’t wait if there are any signs of preterm labor. Call the care team right away or go to the hospital."
          : "Before 37 weeks, don’t wait if you have any signs of preterm labor. Call your care team right away or go to the hospital.",
      listLead: "Signs include:",
      items: [...signs, water],
    };
  }
  return {
    lead: unsureLine(voice),
    listLead: "Go to the hospital if:",
    items: who ? [`${who}’s water breaks without contractions`, "There’s heavy bleeding or constant severe pain", "The baby moves less"]
      : voice === "neutral" ? ["The water breaks without contractions", "There’s heavy bleeding or constant severe pain", "The baby moves less"]
        : ["Your water breaks without contractions", "You bleed heavily", "You have constant severe pain", "Your baby moves less"],
  };
}
export const contractionSourceUrl = "https://www.acog.org/womens-health/faqs/how-to-tell-when-labor-begins";

/**
 * The line in the water broke sheet (TACO, Kami Dec 12). Family-only and agent-reviewed, not clinician-reviewed: a
 * clinician review is required before any public release (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md, "Safety lines").
 * Every water break gets a call; nothing here says it's "normal" or "okay". Sources checked live 2026-12-12:
 * - ACOG, "How to tell when labor begins" (`contractionSourceUrl`, last reviewed November 2025): "If your water breaks,
 *   call the office of your obstetrician–gynecologist (ob-gyn) or other obstetric care provider and follow their instructions."
 * - Cleveland Clinic, "Water Breaking" (updated 10/26/2022): "Call your healthcare provider immediately if you believe your
 *   water broke." "You should contact your healthcare provider right away if you believe your water has broken, especially
 *   if accompanied by fever, foul-smelling odors, blood or a change in the fetus's movements." What they may ask: "How much
 *   fluid came out?" "What color was it?" "Did it have a smell?" "How long has it been since it happened?"
 * - MedlinePlus, "Premature rupture of membranes" (reviewed 5/29/2026): "If you think your membranes have ruptured, contact
 *   your health care provider right away." "If the water breaks before the 37th week of pregnancy, it is called preterm
 *   premature rupture of membranes (PPROM)."
 * - Lamaze, "What to know about your water breaking": gone (HTTP 410) on 2026-12-12, with no new home on lamaze.org, so
 *   nothing here rests on it.
 * Blood (pink) and a bad smell are Cleveland Clinic's "especially"; before 37 weeks, or a week not known, is the preterm
 * rule `contractionGuidance` keeps. Green or brown has no action of its own in these pages, so its line says only to call
 * now and tell them the color, never why.
 */
export const waterCallSources = [
  { source: "Cleveland Clinic, water breaking", url: "https://my.clevelandclinic.org/health/symptoms/24382-water-breaking" },
  { source: "MedlinePlus, early rupture of membranes", url: "https://medlineplus.gov/ency/patientinstructions/000512.htm" },
  { source: "ACOG, when labor begins", url: contractionSourceUrl },
] as const;
type WaterChosen = { color?: string; odor?: string } | undefined;
/** Call now: blood, green or brown, a strong or bad smell, or before 37 weeks or a week not known. */
export const waterCallNow = (water: WaterChosen, pregnancyWeek: number | undefined) =>
  water?.color === "pink" || water?.color === "green" || water?.odor === "strong" || pregnancyWeek === undefined || pregnancyWeek < 37;
/** The line in whoever's words fit, as `contractionGuidance`: hers, her partner's (her by name), or everyday ones. */
/**
 * Marked a false alarm (Leon and Kami, Dec 12), sources rechecked live 2026-12-12:
 * - Cleveland Clinic, "Water Breaking": "Contact your healthcare provider if you’re uncertain if your water is breaking."
 *   "If you’re not sure if your water broke, they can help you."
 * - ACOG, "How to tell when labor begins": "If you think you are in labor (or are not sure), call your ob-gyn or other
 *   obstetric care provider."
 * - ACOG, "Preterm labor and birth" (`pretermSourceUrl`), its signs: "A change in type of vaginal discharge—watery, bloody,
 *   or with mucus". So before 37 weeks, or with the week not known, a scare keeps the call-now line; so do blood, green or
 *   brown, or a strong smell, which the mark doesn't take back. Only otherwise is it the calm line, which never says
 *   anything is fine: only to call if anything changes or she isn't sure.
 */
export function waterCall(water: WaterChosen, pregnancyWeek: number | undefined, voice: "mine" | "neutral" | { name: string } = "mine", falseAlarm = false) {
  const team = voice === "mine" ? "your care team" : voice === "neutral" ? "the care team" : `${voice.name}’s care team`,
    now = waterCallNow(water, pregnancyWeek), preterm = pregnancyWeek === undefined || pregnancyWeek < 37,
    tell = "Tell them when it happened, how much, the color and any smell, and follow their instructions.";
  if (falseAlarm && !now) return { now, title: "Marked as a false alarm", line: `If anything changes or you aren’t sure, call ${team}.` };
  return {
    now,
    title: now ? `Call ${team} now` : `Call ${team} right away`,
    line: preterm ? `Before 37 weeks, don’t wait. Call right away or go to the hospital. ${tell}` : now ? tell : "Tell them these details, and follow their instructions.",
  };
}
/** The longest it says in this voice, so its room is kept from the start and it changing moves nothing (UI-07). */
export function waterCallRoom(voice: "mine" | "neutral" | { name: string } = "mine") {
  const said = [waterCall({}, 40, voice), waterCall({}, undefined, voice), waterCall({}, 40, voice, true)],
    longest = (key: "title" | "line") => said.map((one) => one[key]).reduce((a, b) => (a.length >= b.length ? a : b));
  return { title: longest("title"), line: longest("line") };
}
export const pretermSourceUrl = "https://www.acog.org/womens-health/faqs/preterm-labor-and-birth";
export const medlinePretermSourceUrl = "https://medlineplus.gov/ency/patientinstructions/000486.htm";
export const babyFeverUrl = "https://www.healthychildren.org/English/health-issues/conditions/fever/Pages/Fever-and-Your-Baby.aspx";
export const babyFeverLine = "For a baby 3 months or younger, call the doctor immediately at 100.4°F (38°C) or higher, even without other symptoms. AAP uses this fever cutoff for rectal, mouth, ear and forehead readings; underarm fever may have a lower cutoff.";
/**
 * The line after a logged fever in a baby under 12 weeks (#880). Family-only, and not clinician-reviewed: a clinician
 * review is required before any public release (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md, "Safety lines").
 * AAP, "Fever: When to Call the Pediatrician", checked live 2026-12-06: "Call your child's doctor right away if your
 * child has a fever and: Is younger than 3 months (12 weeks) and has a temperature of 100.4°F (38.0°C) or higher".
 */
export const babyFeverCallUrl = "https://www.healthychildren.org/English/health-issues/conditions/fever/Pages/When-to-Call-the-Pediatrician.aspx";
export const babyFeverCallSource = "AAP, when to call the pediatrician";
export const babyFeverCallTitle = "Call your pediatrician now";
export const babyFeverCallLine = "AAP says to call your child’s doctor right away if your child is younger than 3 months (12 weeks) and has a temperature of 100.4°F (38.0°C) or higher.";
/** At or over these, in the scale the parent logged. Nothing is converted, so a reading is only ever compared in its own unit. */
export const babyFeverCutoff = { f: 100.4, c: 38 } as const;
/** Under 12 weeks: day 0 is the birth date, so day 84 is the first day it no longer applies. */
export const babyFeverDays = 84;
/**
 * Help's line about poop colour, and the line after a diaper is logged white, red or late black (`stoolCall`), which names
 * the colour. Family-only, and not clinician-reviewed: a clinician review is required before any public release
 * (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md, "Safety lines"). AAP, checked live 2027-01-01:
 * - "The Many Colors of Baby Poop": "White poop is quite rare but needs to be brought to the attention of a doctor as soon
 *   as possible.", "Seeing red can mean blood", "any amount of bloody poop should be evaluated because it can be a sign of a
 *   problem", and "Black-colored poop is worth paying attention to because blood typically turns from red to black over
 *   time", which it says doesn't apply to the first few meconium bowel movements.
 * - "Breast-Feeding Questions", for when those are over (`blackStoolDay`): "By day 5, passing black or dark green stools is
 *   not normal. Your baby should be seen to make sure your baby is getting enough milk."
 */
export const stoolLine = "Blood in poop, white, gray or unusually pale poop, or poop still black after the first few days, needs your baby’s doctor. Call them rather than waiting for a pattern in the logs.";
export const stoolLines = {
  white: "White poop needs your baby’s doctor. Call now.",
  red: "Red poop can mean blood, so call your baby’s doctor.",
  black: "Black poop after the first few days can mean blood, so call your baby’s doctor.",
  /** With no birth date to count from, she's the one who knows how old the baby is, so the line says when it counts. */
  blackNoAge: "Black poop after the first 5 days needs your baby’s doctor.",
} as const;
/**
 * The first day black poop is no longer meconium: 5 days old, with day 0 the birth date. AAP says "by day 5" without saying
 * how it counts, and only a birth date is certain here, so this is the later reading: at least four full days old.
 */
export const blackStoolDay = 5;
export const stoolSource = "AAP, stool colors";
export const stoolUrl = "https://www.healthychildren.org/English/ages-stages/baby/Pages/The-Many-Colors-of-Poop.aspx";
/** Help's own words, for a list row. The whole line and its source are on the entry. */
export const stoolMark = "Needs your baby’s doctor";

/**
 * A neutral reference line for the doctor summary (#881). It never compares the baby to it. Family-only; a clinician
 * review is required before any public release. CDC pages read 2026-12-06:
 * - "Newborn Breastfeeding Basics" (https://www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html):
 *   "Your baby is breastfeeding often, 8-12 times per day (24 hours)", and its table's minimum of 6 wet diapers a day
 *   on day 4 and on days 5 to 7.
 * - "How Much and How Often to Feed Infant Formula" (https://www.cdc.gov/infant-toddler-nutrition/formula-feeding/how-much-and-how-often.html):
 *   "Most infant formula-fed newborns will feed 8 to 12 times in 24 hours."
 */
export const newbornReferenceUrl = "https://www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html";
export const newbornReferenceSource = "CDC, Newborn Breastfeeding Basics";
export const newbornReferenceLine = "CDC reference for newborns: 8–12 feeds a day, and 6 or more wet diapers a day from day 5.";


export const babyIllnessUrl = "https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Newborn+Illness+-+How+to+Recognize";
export const babyBreathingUrl = "https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Breathing+Trouble";
export const babyTemperatureNote = "Rectal readings are most reliable for infants. AAP advises against ear thermometers under 6 months. For fever under 12 weeks, do not give fever medicine before being seen.";
export const babyEmergencySigns = [
  "Not breathing or severe trouble breathing: struggling for each breath, or barely able to cry.",
  "Blue or gray lips, tongue or face.",
  "Can’t be woken, not moving or very weak.",
  "New moaning or grunting with each breath.",
  "Choked on something that could be stuck in the throat.",
  "Passed out.",
] as const;
export const newbornErSigns = [
  "Any trouble breathing in a baby under 1 year.",
  "Green vomit (bile).",
  "Floppy or decreased muscle tone.",
  "A weak suck or difficulty keeping up sucking.",
  "A weak or strange cry.",
] as const;
export const feedingWarningSigns = [
  "Breastfeeding fewer than 8 times in 24 hours most days.",
  "Not seeing or hearing swallowing, trouble staying latched, clicking sounds, or fussiness after breastfeeding.",
  "Continued weight loss after day 5.",
  "Fewer than 6 wet diapers and fewer than 3 stools per day by 5 days old.",
  "Skin that looks yellow.",
] as const;
export const postpartumBloodPressureUrl = "https://www.acog.org/womens-health/experts-and-stories/the-latest/3-conditions-to-watch-for-after-childbirth";
export const postpartumBloodPressureLine = "Call your doctor right away if you check your blood pressure and get a systolic reading of 140 mm Hg or higher and/or a diastolic reading of 90 mm Hg or higher.";
export const postpartumBloodPressureRoute = "If you can’t reach your ob-gyn, or if you feel you need immediate care, call 911 or go to the hospital.";

/** CDC’s warning signs were rechecked live on 2026-11-07. Urgent actions stay before any disclosure. */
export const cdcUrgentOpening = "Urgent maternal warning signs, during pregnancy and in the year after delivery. Seek medical care immediately if you experience any signs or symptoms that are listed below. The symptoms below can be a sign of a life-threatening condition.";
export const cdcUrgentSigns: readonly { title: string; detail: string }[] = [
  { title: "Headache that won't go away or gets worse over time", detail: "Feels like the worst headache of your life. Lasts even after treatment with medication and fluid intake. Starts suddenly with severe pain—like a clap of thunder. Throbs and is on one side of your head above your ear. Comes with blurred vision or dizziness." },
  { title: "Dizziness or fainting", detail: "You faint or pass out. You have dizziness and lightheadedness that's ongoing, or comes and goes over many days. You experience a gap in time of which you have no memory." },
  { title: "Changes in your vision", detail: "You see flashes of light or bright spots. You have blind spots or you can't see at all for a short time. Your vision is blurry, you can't focus, or you're seeing double." },
  { title: "Fever of 100.4°F or higher", detail: "You have a temperature of 100.4°F (38°C) or higher." },
  { title: "Extreme swelling of your hands or face", detail: "Swelling in your hands makes it hard to bend your fingers or wear rings. Swelling in your face makes it hard to open your eyes all the way—they feel and look puffy. Your lips and mouth feel swollen or you have a loss of feeling. This swelling is not like the usual slight swelling that most moms have during pregnancy, especially during the last few months of pregnancy." },
  { title: "Thoughts about harming yourself or your baby", detail: "You may think about hurting yourself because you: Feel very sad, hopeless, or not good enough. Don't feel that you have control over your life. Feel extremely worried all the time. You may think about hurting your baby and/or you may have scary thoughts that come when you don't want or that are hard to get rid of." },
  { title: "Trouble Breathing", detail: "You feel short of breath suddenly or over time, as if you can't breathe deeply enough to get enough air in your lungs. Your throat and/or chest feel tight. You have trouble breathing when you're laying down flat, such as needing to prop your head up with pillows to sleep." },
  { title: "Chest pain or fast-beating heart", detail: "You have chest pain, such as: A feeling of tightness or pressure in the center of your chest. Pain that travels to your back, neck, or arm. You have a change in your heartbeat, such as: A fast heartbeat or a pounding in your chest. An irregular heart rate or skipped heartbeats. You feel dizzy, faint, or disoriented. You have trouble catching your breath (talking and breathing are difficult). These symptoms can happen at any time and anywhere or may be triggered by a specific event." },
  { title: "Severe nausea and throwing up", detail: "You feel severely sick to your stomach (nauseous) beyond the normal queasy feeling and throwing up that many moms have in early pregnancy. You are unable to drink for more than 8 hours or eat for more than 24 hours. You throw up and can't keep water or other fluids in your stomach. You have: A dry mouth. Headaches. Confusion. Fever. Dizziness or lightheadedness." },
  { title: "Severe belly pain that doesn't go away", detail: "You have a sharp, stabbing, or cramp-like belly pain that doesn't go away. Your belly pain starts suddenly and is severe, or gets worse over time. You have severe chest, shoulder, or back pain." },
  { title: "Baby's movement stopping or slowing during pregnancy", detail: "You feel that your baby has stopped moving or your baby is moving less than before. There is no specific number of movements that is considered normal. A change in your baby's movement is what is important." },
  { title: "Vaginal bleeding or fluid leaking during pregnancy", detail: "You have any bleeding from your vagina that is more than spotting—like a period. You have fluid leaking out of your vagina. You have vaginal discharge that smells bad." },
  { title: "Vaginal bleeding or discharge after pregnancy", detail: "You have heavy bleeding—soaking through one or more pads in an hour. You pass clots bigger than an egg or you pass tissue. You have vaginal discharge that smells bad." },
  { title: "Severe swelling, redness, or pain of your leg or arm", detail: "Anytime during pregnancy or up to 6 weeks after birth. You have swelling, pain, or tenderness in your leg—usually your calf or in one leg. It may or may not hurt when you touch it. It may hurt when you flex your foot to stand or walk. The painful area can also be red, swollen, and warm to the touch. You have pain, tenderness or swelling in your arm, usually on just one side of your body." },
  { title: "Overwhelming tiredness", detail: "You are suddenly very tired and weak, not like chronic fatigue. You don't have enough energy to go about your day. No matter how much you sleep, you don't feel refreshed. You feel so tired that you don't get up to take care of your baby. You feel sad after having your baby." },
];
export const cdcUrgentClosing = "This list is not meant to cover every symptom you might have. If you feel like something just isn't right, or you aren't sure if it's serious, talk to your health care provider. Be sure to tell them if you are pregnant or were pregnant within the last year.";

/** Numbers to reach someone, with each service's own name. `sms` where the service says it takes texts. */
export const helpLines: readonly { name: string; source?: { name: string; url: string }; note?: string; actions: readonly { label: string; url: string }[] }[] = [
  { name: "911", actions: [{ label: "Call 911", url: "tel:911" }] },
  { name: "988 Suicide & Crisis Lifeline", source: { name: "988lifeline.org", url: "https://988lifeline.org/" },
    actions: [{ label: "Call 988", url: "tel:988" }, { label: "Text 988", url: "sms:988" }] },
  // Remove the note once a call and a text from a Guam phone are recorded.
  { name: "National Maternal Mental Health Hotline", source: { name: "HRSA", url: "https://mchb.hrsa.gov/national-maternal-mental-health-hotline" },
    note: "We haven’t confirmed this number connects from Guam yet. If it doesn’t, call or text 988 for crisis support. In an emergency, call 911.",
    actions: [{ label: "Call 1-833-TLC-MAMA (1-833-852-6262)", url: "tel:18338526262" }, { label: "Text 1-833-TLC-MAMA (1-833-852-6262)", url: "sms:18338526262" }] },
];

export const cdcReuseNote = "CDC material is available free on CDC’s website. Its use does not imply CDC, HHS or US Government endorsement of Håfa Baby or Shimizu Technology.";

// AAP HealthyChildren, “Why Babies Spit Up” and “Causes of Vomiting in Infants & Children”.
// https://www.healthychildren.org/English/ages-stages/baby/feeding-nutrition/Pages/Why-Babies-Spit-Up.aspx
// https://www.healthychildren.org/english/health-issues/conditions/abdominal/pages/infant-vomiting.aspx
export const spitUpSource = "https://www.healthychildren.org/English/ages-stages/baby/feeding-nutrition/Pages/Why-Babies-Spit-Up.aspx";
export const vomitingSource = "https://www.healthychildren.org/english/health-issues/conditions/abdominal/pages/infant-vomiting.aspx";
export const spitUpDistinction = "Spit-up flows out, often with a burp. Vomiting is forceful.";
export const spitUpIntake = "Spit-up can look like more than it is. Intake stays what your baby drank. Log any re-feed as a new feed.";
// Three in 24 hours is the app’s reminder threshold, not an AAP cutoff or a reason to wait.
// Newborn reference: https://www.uwmedicine.org/sites/stevie/files/2018-11/Newborn-Warning-Signs-English.pdf
// Emergency signs: https://www.seattlechildrens.org/conditions/a-z/emergency-symptoms-not-to-miss/
export const spitUpCallTitle = "Call your pediatrician now";
export const spitUpCallLine = "Call for blood, green or yellow spit-up or vomit, or repeated forceful vomiting. Call right away if your baby can’t keep feeds down, seems unwell, or has fewer wet diapers. Mention poor weight gain.";
/**
 * Green is more urgent than yellow. AAP's "Spitting Up - Reflux" (read live 2027-01-02) puts "Bile (green color) in the
 * spit-up" under "Go to ER Now"; its vomiting page's ER line is green, "Exception: stomach juice which is yellow". One box
 * is either color, so the call stays for both and the ER line names green alone, in the words Help already uses
 * (`newbornErSigns`).
 */
export const spitUpErLine = "Go to the ER now for green vomit (bile).";
export const spitUpErSource = "https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Spitting+Up+-+Reflux";
export const spitUpFeedWarning = "Forceful vomiting within 15–30 minutes of every feed can be a sign of pyloric stenosis and needs prompt medical care.";
export const spitUpEmergency = "Call 911 if your baby is choking and can’t breathe, turns blue, or goes limp.";
