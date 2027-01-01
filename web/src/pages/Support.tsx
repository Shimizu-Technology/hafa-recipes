const email = 'support@shimizu-technology.com';

export default function Support() {
  return (
    <div className="page">
      <div className="container">
        <h1>Support</h1>
        <p>
          Something not working, or not sure how to do it? Email{' '}
          <a href={`mailto:${email}`}>{email}</a>. We usually reply within 24 to 48 hours.
        </p>

        <h2>Saving recipes</h2>

        <h3>How do I save a recipe from a video or a website?</h3>
        <p>
          In TikTok or Safari, tap Share and choose Håfa Recipes. You can also copy a link and paste it in the app under Import.
        </p>

        <h3>Which videos and websites work?</h3>
        <p>
          Cooking videos from TikTok, Instagram and YouTube, and recipe pages from most blogs, publishers and independent sites. Every site is built differently, so if one doesn’t come in right,{' '}
          <a href={`mailto:${email}?subject=H%C3%A5fa%20Recipes%20website%20extraction%20issue`}>email us the link</a>.
        </p>

        <h3>How does Håfa read a recipe?</h3>
        <p>
          AI pulls out the ingredients, steps and cooking times. For a video, it uses the caption, the sound and what’s on screen. It can make mistakes, so check the amounts and steps before you cook.
        </p>

        <h3>Can I save a recipe card or a cookbook page?</h3>
        <p>
          Yes. Take photos or choose screenshots, up to 10 for one recipe. Handwriting works too. You can also paste the text of a recipe or write your own.
        </p>

        <h2>Using the app</h2>

        <h3>Who can see my recipes?</h3>
        <p>
          New recipes start public, so other people can find them in Discover with credit to you and the original source. You can make any recipe private, or change the default in the app under Settings, “New recipes start as.”
        </p>

        <h3>Does it work offline?</h3>
        <p>
          Recipes and groceries do. When you’re signed in, recipes from your library that you opened recently stay on your phone, and you can mark others to keep offline. Your grocery list works offline and syncs when you reconnect. Importing a recipe needs the internet.
        </p>

        <h3>What does it cost?</h3>
        <p>Nothing. Håfa Recipes is free.</p>

        <h3>Is there an Android version?</h3>
        <p>No. Håfa Recipes is for iPhone and iPad.</p>

        <h2>Your account</h2>

        <h3>Is my data safe?</h3>
        <p>
          Your recipes travel over an encrypted connection, and sign-in is handled by Clerk. We don’t share your recipes or personal data with anyone for marketing. The <a href="/privacy">Privacy Policy</a> has the details.
        </p>

        <h3>How do I delete my account?</h3>
        <p>
          In the app, open Settings and choose Delete account. This deletes what you saved in every Håfa app with that account. If you no longer have the app, <a href="/delete-account">ask us to delete it</a>.
        </p>

        <h2>About Håfa Recipes</h2>
        <p>
          Håfa Recipes is made by{' '}
          <a href="https://shimizu-technology.com" target="_blank" rel="noopener noreferrer">Shimizu Technology</a>, a small software company in Guam. “Håfa” comes from “Håfa Adai,” the CHamoru greeting that means hello or welcome.
        </p>
        <p>
          Found a bug, or have an idea? <a href={`mailto:${email}`}>Tell us</a>.
        </p>
      </div>
    </div>
  );
}
