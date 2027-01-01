import { useEffect, useState } from 'react';
import { useAuth } from '@clerk/expo';
import RecipeChatModal from '@/components/RecipeChatModal';
import { onOpenAskHafa } from '@/lib/askHafa';

/** The tabs' one general chat, opened by the Ask button in each tab's header or bar. */
export function AskHafaChat() {
  const { isSignedIn, userId } = useAuth();
  const [showChat, setShowChat] = useState(false);
  const [hasOpenedChat, setHasOpenedChat] = useState(false);
  // No chat stays open from the previous account, signed out or switched.
  useEffect(() => () => { setShowChat(false); setHasOpenedChat(false); }, [userId]);
  useEffect(() => isSignedIn ? onOpenAskHafa(() => { setHasOpenedChat(true); setShowChat(true); }) : undefined, [isSignedIn]);
  return isSignedIn && hasOpenedChat ? <RecipeChatModal isVisible={showChat} onClose={() => setShowChat(false)} /> : null;
}
