export default function Support() {
  return (
    <div className="page">
      <div className="container">
        <h1>Support</h1>
        <p>
          Need help with Håfa Recipes? We're here for you!
        </p>

        <h2>Contact Us</h2>
        <p>
          The best way to reach us is by email. We typically respond within 24-48 hours.
        </p>
        <p>
          <strong>Email:</strong> <a href="mailto:support@shimizu-technology.com">support@shimizu-technology.com</a>
        </p>

        <h2>Frequently Asked Questions</h2>

        <h3>What video platforms are supported?</h3>
        <p>
          Håfa Recipes currently supports TikTok, YouTube, and Instagram cooking videos. Simply paste the video URL and our AI will extract the recipe.
        </p>

        <h3>What recipe websites are supported?</h3>
        <p>
          We aim to support recipe pages from popular blogs, publishers, and independent websites. Some sites format recipes differently, so if a page does not import cleanly, email us at{' '}
          <a href="mailto:support@shimizu-technology.com?subject=H%C3%A5fa%20Recipes%20website%20extraction%20issue">support@shimizu-technology.com</a>{' '}
          with the link and we can tune support for it.
        </p>

        <h3>How does the recipe extraction work?</h3>
        <p>
          Paste a link to a cooking video or recipe website, and our AI pulls out the ingredients, steps, and cooking times. For videos, it uses the caption, the audio, and what's shown on screen.
        </p>
        <p>
          You can also paste recipe text, scan photos or screenshots, or write a recipe yourself. AI can make mistakes, so check the amounts and steps before you cook.
        </p>

        <h3>Can I extract recipes from photos?</h3>
        <p>
          Yes! You can scan handwritten or printed recipe cards using your camera. We support multi-page recipes with up to 10 images.
        </p>

        <h3>Who can see my recipes?</h3>
        <p>
          New recipes start public, so other people can find them in Discover with credit to you and the original source. You can make any recipe private, or change the default in the app under Settings, "New recipes start as."
        </p>

        <h3>Is my data secure?</h3>
        <p>
          Absolutely. We use industry-standard encryption and secure authentication through Clerk. Your recipes and personal data are stored securely and are never shared with third parties for marketing purposes.
        </p>

        <h3>Can I use the app offline?</h3>
        <p>
          Yes, for recipes and groceries. When you're signed in, recipes from your library that you opened recently stay on your device, and you can mark others to keep offline. Your grocery list works offline and syncs when you reconnect. Importing a recipe needs an internet connection.
        </p>

        <h3>How do I delete my account?</h3>
        <p>
          You can delete your account through the app's Settings page. If you no longer have the app, <a href="/delete-account">request account deletion here</a>. This also deletes what you saved in other Håfa apps with the same account.
        </p>

        <h3>Is there an Android version?</h3>
        <p>
          No. Håfa Recipes is available on iPhone and iPad.
        </p>

        <h3>Does Håfa Recipes cost anything?</h3>
        <p>
          No, Håfa Recipes is free.
        </p>

        <h2>Bug Reports & Feature Requests</h2>
        <p>
          Found a bug or have an idea for a feature? We'd love to hear from you! Send us an email at{' '}
          <a href="mailto:support@shimizu-technology.com">support@shimizu-technology.com</a> with details.
        </p>

        <h2>About Håfa Recipes</h2>
        <p>
          Håfa Recipes is developed by{' '}
          <a href="https://shimizu-technology.com" target="_blank" rel="noopener noreferrer">Shimizu Technology</a>, 
          a small software company based in Guam, USA. 
          "Håfa" comes from "Håfa Adai," the Chamorro greeting meaning "Hello" or "Welcome."
        </p>
        <p>
          Our mission is to make cooking more accessible by preserving and organizing recipes from social media 
          and family traditions using the power of AI.
        </p>
      </div>
    </div>
  );
}
