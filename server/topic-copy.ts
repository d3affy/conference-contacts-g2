import type { TopicEdit } from './topic-personal.ts';

export function topicProposalPrompt(edit:TopicEdit) {
  return edit.action==='mark'?'Add a mark in Brief?':'Add this to your Brief notes?';
}

export function topicEditConfirmation(edit:TopicEdit) {
  switch(edit.action) {
    case 'mark': return edit.marked?'Marked.':'Mark cleared.';
    case 'set_conversation': return 'Conversation starter updated in Brief.';
    case 'add_note': return 'Note added to Brief.';
    case 'edit_note': return 'Note updated in Brief.';
    case 'remove_note': return 'Note removed from Brief.';
  }
}
