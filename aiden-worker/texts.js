// Every text a visitor can get from the server. [HTTP status, words]
const TEXTS = {
  OLD_PAGE:         [200, 'This chat has a new version. Please refresh the page to continue, or write to sales@meshteq.com.'],
  NOT_READY:        [503, 'Chat is not available at the moment. Please write to sales@meshteq.com.'],
  CHECK_NEEDED:     [403, 'Please confirm that you are human first.'],
  CHECK_FAILED:     [403, 'The check did not work. Please try again, or write to sales@meshteq.com.'],
  DETAILS_NEEDED:   [400, 'Please check your name and email address.'],
  SESSION_ENDED:    [403, 'This chat session has ended. Please confirm that you are human, then send your message again.'],
  SESSION_FULL:     [429, 'This chat has reached its limit of 30 messages. Please write to sales@meshteq.com and our team will help.'],
  LIMIT_MINUTE:     [429, "You've sent too many messages. Please wait a minute before trying again."],
  LIMIT_DAY:        [429, "You've reached today's limit for this chat. Please write to sales@meshteq.com and our team will help."],
  LIMIT_SESSIONS:   [429, 'Too many new chats were started from your network. Please try again in an hour, or write to sales@meshteq.com.'],
  DAILY_CAP:        [503, 'Aiden is very busy today. Please write to sales@meshteq.com and our team will help.'],
  MESSAGE_NEEDED:   [400, 'Please type a message.'],
  MESSAGE_TOO_LONG: [400, 'Your message is too long. Please use up to 1,000 characters.'],
  AI_TROUBLE:       [503, "I'm having trouble right now. Please write to sales@meshteq.com."],
  BAD_REQUEST:      [400, 'Something went wrong. Please write to sales@meshteq.com.'],
  TOO_LARGE:        [413, 'Something went wrong. Please write to sales@meshteq.com.'],
  TROUBLE:          [503, 'Something went wrong. Please write to sales@meshteq.com.']
};

export const NO_ANSWER = 'Could you rephrase that?';
export const PLAIN_SUMMARY = 'Aiden provided guidance during the chat.';
export const NO_SUMMARY = 'Aiden could not answer in this chat.';

// For the technical log: our own codes (OPENAI_500), else only the kind of error. The full message of an error
// can quote what a visitor wrote, or a secret address.
export const forLog = err => /^[A-Z0-9_]+$/.test(err?.message) ? err.message : String(err?.name);

export function refusal(code) {
  const [status, reply] = TEXTS[code] || TEXTS.TROUBLE;
  return { status, body: { error: code, reply } };
}
