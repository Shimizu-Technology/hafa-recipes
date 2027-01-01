export default function Privacy() {
  return (
    <div className="page">
      <div className="container">
        <h1>Privacy Policy</h1>
        <p><em>Last updated: January 2, 2027</em></p>

        <h2>Overview</h2>
        <p>
          Håfa Recipes is committed to protecting your privacy. This Privacy Policy explains how we collect, use, and safeguard your information when you use our mobile application and website.
        </p>

        <h2>Information We Collect</h2>
        <p>
          When you create an account and use Håfa Recipes, we collect:
        </p>
        <ul>
          <li><strong>Account Information:</strong> Email address and authentication data (managed securely by Clerk)</li>
          <li><strong>Recipe Data:</strong> Recipes you extract, create, or save, including ingredients, steps, and images</li>
          <li><strong>Grocery Lists and Meal Plans:</strong> Items you add to grocery lists and meal plans you create</li>
          <li><strong>Mobile App Usage Analytics (On by Default):</strong> In app versions that include usage analytics, it is on by default and collects anonymous product-interaction counts (such as screens viewed and features used) and an anonymous device ID, not linked to your account. Mobile app analytics never include recipe content, location data, or session replays, and you can turn it off at any time in the app's Settings</li>
          <li><strong>Website Analytics (hafa-recipes.com):</strong> Page views, page leaves, autocaptured page interactions, and privacy-masked session replays. All form inputs are masked in session replays, and sensitive query parameters (<code>token</code>, <code>code</code>, <code>state</code>, <code>auth</code>, and <code>email</code>) are redacted from captured URLs and referrers before sending</li>
          <li><strong>Support and Diagnostics:</strong> Basic device and error information used to keep the app reliable</li>
        </ul>

        <h2>How We Use Your Information</h2>
        <p>We use your information to:</p>
        <ul>
          <li>Provide and maintain the Håfa Recipes service</li>
          <li>Extract recipes from cooking videos and estimate recipe nutrition and costs using AI</li>
          <li>Sync your recipes and grocery lists across devices</li>
          <li>Improve our AI extraction accuracy and app features</li>
          <li>Send important service updates (you can opt out)</li>
        </ul>

        <h2>Third-Party Services</h2>
        <p>We use the following third-party services:</p>
        <ul>
          <li><strong>Clerk:</strong> For secure authentication (email, Google, Apple sign-in)</li>
          <li><strong>OpenAI:</strong> For AI-powered recipe extraction, nutrition estimates, recipe cost estimates (ingredient text is sent to OpenAI to estimate costs), text-to-speech, and chat features</li>
          <li><strong>PostHog:</strong> For usage analytics (US host) — anonymous product-interaction counts and an anonymous device ID in the mobile app, on by default with an opt-out in Settings (no recipe content, no location, no session replay), and page views, page leaves, autocaptured interactions, and session replays with all form inputs masked and sensitive URL query parameters redacted on hafa-recipes.com</li>
          <li><strong>Amazon S3:</strong> For secure storage of recipe and chat images</li>
          <li><strong>Render and Neon:</strong> For hosting our backend API and database</li>
          <li><strong>Sentry:</strong> For crash reporting and diagnostics</li>
        </ul>
        <p>
          These services have their own privacy policies. We recommend reviewing them for more information.
        </p>

        <h2>Usage Analytics</h2>
        <p>
          We use PostHog (US host) differently in the mobile app and on our website:
        </p>
        <ul>
          <li>
            <strong>Mobile app:</strong> In app versions that include usage analytics, it is on by default and collects anonymous product-interaction counts and an anonymous device ID so we can see which features are helpful. This data is not linked to your account and never includes recipe content, location data, or session replays, and you can opt out at any time in the app's Settings ("Share usage analytics").
          </li>
          <li>
            <strong>Website (hafa-recipes.com):</strong> Collects page views, page leaves, autocaptured page interactions, and session replays so we can understand how visitors use the site and fix usability issues. All form inputs are masked in session replays, and sensitive query parameters (<code>token</code>, <code>code</code>, <code>state</code>, <code>auth</code>, and <code>email</code>) are redacted from captured page and referrer URLs before events are sent.
          </li>
        </ul>

        <h2>Data Storage & Security</h2>
        <p>
          Your data is stored on our hosted backend and database. We use industry-standard encryption for data transmission (HTTPS/TLS). Recipe and chat images are stored in Amazon S3.
        </p>
        <p>
          If you attach a photo in AI chat, we send it to OpenAI to answer your request and store it with that conversation so the chat can keep its context. Chat-image links are not an authentication boundary: anyone who obtains a link may be able to view the image until it is removed. Do not upload sensitive personal information. Supported app versions request deletion of stored chat images when you clear their conversation. If deletion fails, the app retries later and the images may remain available until a retry succeeds. Deleting your account removes the remaining images associated with your account.
        </p>
        <p>
          We retain your data for as long as your account is active. You can delete your account through the app's Settings or <a href="/delete-account">request deletion without the app</a>. One Håfa account works in every Håfa app, so deleting it also deletes what you saved in Håfa Baby and Håfa Workouts with that account. <a href="/delete-account">See what is deleted and what stays with people you share with</a>.
        </p>

        <h2>Original scanned pages</h2>
        <p>
          Håfa keeps the original photo pages of scanned recipes privately so you can compare them with the extracted recipe later. We explain this before scanning. Only the recipe owner can request short-lived links to these pages. Original pages are never included in Discover or shared recipe views, even when the recipe is public.
        </p>
        <p>
          You can remove original pages from an individual recipe at any time. Removing pages, deleting the recipe, or deleting your account queues deletion from storage; cleanup retries if a storage service is temporarily unavailable.
        </p>

        <h2>Your Rights</h2>
        <p>You have the right to:</p>
        <ul>
          <li>Access your personal data</li>
          <li>Export your recipes</li>
          <li>Delete your account and its data in every Håfa app</li>
          <li>Opt out of anonymous mobile app usage analytics in the app's Settings</li>
          <li>Opt out of non-essential communications</li>
        </ul>

        <h2>Children's Privacy</h2>
        <p>
          Håfa Recipes is not intended for children under 13. We do not knowingly collect personal information from children under 13.
        </p>

        <h2>Changes to This Policy</h2>
        <p>
          We may update this Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the "Last updated" date.
        </p>

        <h2>Contact Us</h2>
        <p>
          If you have questions about this Privacy Policy or your data, please contact us at:
        </p>
        <p>
          <strong>Email:</strong> <a href="mailto:support@shimizu-technology.com">support@shimizu-technology.com</a>
        </p>
        <p>
          <strong>Company:</strong> <a href="https://shimizu-technology.com" target="_blank" rel="noopener noreferrer">Shimizu Technology</a><br />
          Based in Guam, USA
        </p>
      </div>
    </div>
  );
}
