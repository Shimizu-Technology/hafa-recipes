import { useEffect, useState } from 'react';
import { useAuth } from '@clerk/expo';
import RecipeChatModal from '@/components/RecipeChatModal';
import { onOpenAskHafa } from '@/lib/askHafa';

/** The tabs' one general chat, opened by the Ask button in each tab's header or bar. */
export function AskHafaChat() {
  const { isSignedIn } = useAuth();
  const [showChat, setShowChat] = useState(false);
  const [hasOpenedChat, setHasOpenedChat] = useState(false);
  // A signed-out device keeps no chat open from the previous account.
  useEffect(() => { if (!isSignedIn) { setShowChat(false); setHasOpenedChat(false); } }, [isSignedIn]);
  useEffect(() => isSignedIn ? onOpenAskHafa(() => { setHasOpenedChat(true); setShowChat(true); }) : undefined, [isSignedIn]);
  return isSignedIn && hasOpenedChat ? <RecipeChatModal isVisible={showChat} onClose={() => setShowChat(false)} /> : null;
}
