import { Fragment, useEffect, useRef, useState } from 'react';
import { appPictures, pictureHeight, pictureSet, pictureWidth, type AppPicture } from '../appPictures';
import { appStore } from '../site';

const Download = () => (
  <a href={appStore} target="_blank" rel="noopener noreferrer" className="cta">Get the app</a>
);

/** An app picture in a phone. It follows the visitor's light or dark setting. */
function Phone({ name, sizes, first = false }: { name: AppPicture; sizes: string; first?: boolean }) {
  return (
    <div className={`phone phone-${name}`}>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcSet={pictureSet(name, 'dark')} sizes={sizes} />
        <img
          srcSet={pictureSet(name, 'light')} sizes={sizes} src={`/images/app/${name}-light-804.webp`}
          alt={appPictures[name]} width={pictureWidth} height={pictureHeight}
          loading={first ? 'eager' : 'lazy'} fetchPriority={first ? 'high' : undefined} decoding="async"
        />
      </picture>
    </div>
  );
}

const steps: { name: AppPicture; title: string; text: string }[] = [
  { name: 'plan', title: 'Plan the week', text: 'Put saved recipes on the days you’ll cook them.' },
  { name: 'review', title: 'Shop from one list', text: 'Uncheck what you have. Share the list with your household.' },
  { name: 'cook', title: 'Cook step by step', text: 'Big steps, the amounts you need and timers that keep running.' },
];

// Real photos under CC BY 2.0. web/README.md says who took each one and what we changed.
const commons = 'https://commons.wikimedia.org/wiki/File:';
const dishes = [
  { file: 'kelaguen', name: 'Kelaguen', alt: 'A bowl of kelaguen with green onion and red pepper, titiyas beside it', by: 'Janine', photo: `${commons}Chamorro_sampler_(46480092422).jpg` },
  { file: 'red-rice', name: 'red rice', alt: 'A scoop of red rice beside barbecued ribs', by: 'Daniel Ramirez', photo: `${commons}Eating_at_Terry%27s_in_Guam_(49331976971).jpg` },
  { file: 'finadenne', name: 'fina’denne’', alt: 'A cup of fina’denne’ with onion and pepper, white rice beside it', by: 'Janine', photo: `${commons}Must_have_fina%27denne!_(3914403469).jpg` },
  { file: 'barbecue', name: 'barbecue', alt: 'Barbecued meat on a plate of fried rice', by: 'Janine', photo: `${commons}Chamorro_bbq_meat_%26_fried_rice_plate_(3914403609).jpg` },
];

export default function Home() {
  // Phones swipe the row of pictures, so there it takes focus for anyone scrolling with a keyboard.
  const row = useRef<HTMLDivElement>(null);
  const [swipes, setSwipes] = useState(true);
  useEffect(() => {
    const measure = () => { if (row.current) setSwipes(row.current.scrollWidth > row.current.clientWidth); };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <div>
            <h1>Recipes worth keeping</h1>
            <p className="lead">Save a recipe from TikTok, Instagram, YouTube, a website or a family card. Then plan it, shop for it and cook it.</p>
            <Download />
            <p className="note">Free on iPhone and iPad</p>
          </div>
          <div className="stage">
            <Phone name="recipe" sizes="294px" first />
            <Phone name="library" sizes="294px" />
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2 id="link-to-dinner">One recipe, from link to dinner</h2>
          <p className="intro">In TikTok or Safari, tap Share and choose Håfa Recipes. It pulls out the ingredients and steps, and points out details to check.</p>
          <div ref={row} className="steps" role="region" aria-labelledby="link-to-dinner" tabIndex={swipes ? 0 : undefined}>
            {steps.map((step) => (
              <div key={step.name}>
                <Phone name={step.name} sizes="264px" />
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section>
        <div className="wrap pair">
          <div>
            <h2>Keep a family favorite</h2>
            <p className="intro">Take a photo of a card in someone’s handwriting. Håfa reads it, you check the details, and the recipe is there the next time someone asks for it.</p>
          </div>
          <div className="scene">
            <img
              className="paper" src="/images/recipe-card.webp" width="1050" height="696" loading="lazy" decoding="async"
              alt="A handwritten card. Red Rice (for the party): 3 cups rice, rinse! 2 T achiote, 3½ c water, ½ onion, 2 garlic, 1 T oil, salt. Simmer low 20 min."
            />
            <Phone name="redrice" sizes="220px" />
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap pair">
          <div>
            <h2>Made in Guam</h2>
            <p className="intro">For the recipes passed around a table, and the ones passed around a group chat. Håfa comes from Håfa Adai, a welcome. Our mark is inspired by the CHamoru latte stone.</p>
          </div>
          <div>
            <div className="table">
              {dishes.map(({ file, alt }) => (
                <img
                  key={file} src={`/images/dishes/${file}-640.webp`} srcSet={`/images/dishes/${file}-320.webp 320w, /images/dishes/${file}-640.webp 640w`}
                  sizes="(min-width: 56.25em) 290px, 210px" alt={alt} width="640" height="640" loading="lazy" decoding="async"
                />
              ))}
            </div>
            <p className="credit">
              Photos: {dishes.map(({ file, name, by, photo }, index) => (
                <Fragment key={file}>{index > 0 && ', '}<a href={photo}>{name}</a> by {by}</Fragment>
              ))}. <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>, cropped.
            </p>
          </div>
        </div>
      </section>

      <section className="last">
        <div className="wrap">
          <h2>Keep your next recipe</h2>
          <Download />
        </div>
      </section>
    </>
  );
}
