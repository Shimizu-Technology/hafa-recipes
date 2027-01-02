export default function DeleteAccount() {
  return (
    <div className="page">
      <div className="container">
        <h1>Delete your Håfa Recipes account</h1>
        <p>
          You can request deletion of your Håfa Recipes account and its associated
          data even if you no longer have the app installed.
        </p>

        <h2>What is deleted</h2>
        <p>
          One Håfa account works in every Håfa app. Deleting it deletes what you saved
          in all of them with that account, not only in Håfa Recipes:
        </p>
        <ul>
          <li><strong>Håfa Recipes:</strong> your recipes and collections, the grocery items you added, your own pantry and your meal plans</li>
          <li><strong>Håfa Baby:</strong> your records, photos and files, and conversations</li>
          <li><strong>Håfa Workouts:</strong> your workouts, plans and history</li>
        </ul>
        <p>
          Some shared things stay for the people you share them with. A shared grocery
          list and pantry stay, without the grocery items you added. If a Håfa Baby
          family you added to still has a parent, what you added stays with them.
          Copies that other people saved of your shared recipes, workouts or plans
          stay too.
        </p>

        <h2>In the app</h2>
        <p>
          Open Settings, choose Delete account, and follow the confirmations.
          The app also attempts to clear chat history saved on this device. If
          that fails, uninstall Håfa Recipes to remove the local data.
        </p>

        <h2>Without the app</h2>
        <p>
          Email <a href="mailto:support@shimizu-technology.com?subject=H%C3%A5fa%20Recipes%20account%20deletion%20request">support@shimizu-technology.com</a> from
          the address connected to your account and ask us to delete it. If you
          cannot use that address, tell us which address was on the account so we
          can verify ownership before deleting it. Do not send a password or
          sign-in code.
        </p>
        <p>
          We will confirm your request by email. Read our{' '}
          <a href="/privacy">Privacy Policy</a> for more about how we handle your data.
        </p>
      </div>
    </div>
  );
}
