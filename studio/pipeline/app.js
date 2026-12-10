// tsc/pilot/page/core/config.js
var SAMPLE_PROJECT = "sample";
function plausibleProjectId(value) {
  return value.length >= 1 && value.length <= 200 && !/[\s\u0000-\u001f\u007f]/.test(value);
}
function choosePage(attributes) {
  if (attributes.backend === void 0 || attributes.backend === "stand-in") {
    return { backend: "stand-in", projectId: SAMPLE_PROJECT, canAnswerReading: true, storagePrefix: `unfold.page.stand-in.${SAMPLE_PROJECT}.` };
  }
  if (attributes.backend !== "live")
    return { backend: "unavailable" };
  const projectId2 = attributes.project ?? "";
  if (!plausibleProjectId(projectId2))
    return { backend: "unavailable" };
  return { backend: "live", projectId: projectId2, canAnswerReading: false, storagePrefix: `unfold.page.live.${encodeURIComponent(projectId2)}.` };
}

// tsc/pilot/page/core/contract.js
var NoAnswer = class extends Error {
  /** A rejection that says what got no answer; it never claims the action failed. */
  constructor(what) {
    super(`No answer arrived for ${what}.`);
    this.name = "NoAnswer";
  }
};
var WORDS_LIMIT_BYTES = 16384;
function utf8Bytes(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return bytes;
}
var UnreadableAnswer = class extends NoAnswer {
  /** A rejection that says what arrived unreadable; it never guesses what the answer meant. */
  constructor(what) {
    super(`${what} in the agreed shape`);
    this.name = "UnreadableAnswer";
  }
};
var Disconnected = class extends NoAnswer {
};
var KNOWN_STOP_OPTIONS = ["stop-here", "smaller-version", "add-money", "acknowledge", "retry", "retry-reading", "check-again"];
function isKnownStopOption(option) {
  return KNOWN_STOP_OPTIONS.includes(option.kind);
}

// tsc/pilot/page/core/draft.js
var EMPTY = { text: "", version: "not-yet-known", correcting: null };
function isVersion(value) {
  if (value === null)
    return true;
  if (typeof value !== "object")
    return false;
  const version = value;
  return typeof version.id === "string" && Number.isInteger(version.number);
}
function isCorrecting(value) {
  if (value === null)
    return true;
  if (typeof value !== "object")
    return false;
  const c = value;
  return typeof c.remarkId === "string" && Number.isInteger(c.revision) && typeof c.remarkWords === "string";
}
var DraftKeeper = class {
  store;
  draft;
  /** Whether the last write reached the device. False means the draft lives only in this tab. */
  onDevice = true;
  /** Promise: starts with the draft an earlier visit left on the device, or an empty one. */
  constructor(store) {
    this.store = store;
    this.draft = EMPTY;
    try {
      const saved = JSON.parse(store.read() ?? "null");
      if (saved !== null && typeof saved.text === "string" && (saved.version === "not-yet-known" || isVersion(saved.version)) && isCorrecting(saved.correcting ?? null)) {
        this.draft = { text: saved.text, version: saved.version, correcting: saved.correcting ?? null };
      }
    } catch {
    }
  }
  /** Promise: the draft as it stands. */
  current() {
    return this.draft;
  }
  /** Promise: true while the draft is kept on the device; false after the device refused the last write. */
  keptOnDevice() {
    return this.onDevice;
  }
  /**
   * Promise: keeps the new text. An empty draft that gets its first character takes `shownNow` as its version;
   * after that the version never changes until the draft is sent or emptied.
   */
  type(text, shownNow) {
    const starting = this.draft.text === "" && text !== "";
    const version = text === "" && this.draft.correcting === null ? "not-yet-known" : starting ? shownNow : this.draft.version;
    return this.keep({ ...this.draft, text, version });
  }
  /** Promise: a draft started while the page did not know the version takes the version once it is known. */
  settle(shownNow) {
    if (this.draft.version === "not-yet-known" && shownNow !== "not-yet-known" && this.draft.text !== "") {
      this.keep({ ...this.draft, version: shownNow });
    }
  }
  /** Promise: the draft becomes his correction of the reading of this remark, kept across a reload. */
  startCorrection(correcting) {
    this.keep({ ...this.draft, correcting });
  }
  /** Promise: the draft is an ordinary remark again; its text stays. */
  cancelCorrection() {
    this.keep({ ...this.draft, correcting: null });
  }
  /**
   * Promise: replaces the draft with `text` about `version` only if the device keeps it; answers whether it did.
   * When the device refuses, the draft stays exactly as it was, so nothing he had in Say is lost.
   */
  replaceIfKept(text, version) {
    const before = this.draft;
    if (this.keep({ text, version, correcting: null }))
      return true;
    this.draft = before;
    return false;
  }
  /** Promise: an empty draft, kept as such on the device. */
  clear() {
    this.keep(EMPTY);
  }
  /**
   * Promise: the action this draft becomes when sent, or null when there is nothing to send
   * (only spaces), it is longer than the backend accepts, or the version it is about is not known yet. His words are never changed.
   */
  toAction(ids) {
    const { text, version, correcting } = this.draft;
    if (text.trim() === "" || utf8Bytes(text) > WORDS_LIMIT_BYTES)
      return null;
    if (correcting !== null) {
      return {
        kind: "correct-reading",
        projectId: ids.projectId,
        actionId: ids.actionId,
        remarkId: correcting.remarkId,
        remarkRevision: correcting.revision,
        verdict: { kind: "not-what-i-meant", words: text }
      };
    }
    if (version === "not-yet-known")
      return null;
    return {
      kind: "send-remark",
      projectId: ids.projectId,
      actionId: ids.actionId,
      words: text,
      aboutVersion: version,
      device: ids.device,
      writtenAt: ids.writtenAt,
      picture: null
    };
  }
  /** Keeps the draft in memory and on the device; answers whether the device kept it. */
  keep(draft2) {
    this.draft = draft2;
    this.onDevice = this.store.write(JSON.stringify(draft2));
    return this.onDevice;
  }
};
function putBackIntoSay(outbox2, draft2, actionId, how, version) {
  const entry = outbox2.entries().find((item) => item.action.actionId === actionId);
  if (entry === void 0 || entry.action.kind !== "send-remark")
    return "gone";
  const now = draft2.current();
  if (now.correcting !== null)
    return "say-occupied";
  const empty2 = now.text.trim() === "";
  if (how === "into-empty-say" && !empty2)
    return "say-occupied";
  const kept = empty2 ? draft2.replaceIfKept(entry.action.words, version) : draft2.replaceIfKept(`${now.text}

${entry.action.words}`, now.version === "not-yet-known" ? version : now.version);
  if (!kept)
    return "not-kept";
  outbox2.remove(actionId);
  return "moved";
}

// tsc/pilot/page/core/ids.js
function newActionId(source, now = Date.now, random = Math.random) {
  if (typeof source?.randomUUID === "function")
    return source.randomUUID();
  return `${now()}-${random().toString(36).slice(2) || "0"}`;
}

// tsc/pilot/page/core/actions.js
function actionFor(act, projectId2, actionId) {
  switch (act.do) {
    case "version":
      return { kind: act.kind, projectId: projectId2, actionId, version: act.version, fingerprint: act.fingerprint, seenDeliveryRevision: act.seenDeliveryRevision };
    case "forecast":
      if (act.answer.kind === "open-change-it")
        return null;
      return {
        kind: "answer-forecast",
        projectId: projectId2,
        actionId,
        forecastId: act.forecastId,
        forVersion: act.forVersion,
        fingerprint: act.fingerprint,
        seenRemarkRevision: act.seenRemarkRevision,
        answer: act.answer
      };
    case "retry-reading":
      return { kind: "retry-reading", projectId: projectId2, actionId, remarkId: act.remarkId, stopId: act.stopId, seenRemarkRevision: act.seenRemarkRevision };
    case "check-again":
      return { kind: "check-again", projectId: projectId2, actionId, remarkId: act.remarkId, stopId: act.stopId, seenRemarkRevision: act.seenRemarkRevision };
    case "acknowledge":
      return { kind: "acknowledge-stop", projectId: projectId2, actionId, remarkId: act.remarkId, stopId: act.stopId, seenRemarkRevision: act.seenRemarkRevision };
    case "reroll":
      return {
        kind: "play-input",
        projectId: projectId2,
        actionId,
        version: act.version,
        fingerprint: act.fingerprint,
        selectionRevision: act.selectionRevision,
        saveRevision: act.saveRevision,
        input: "reroll"
      };
    default:
      return null;
  }
}
function answerAction(act, projectId2, actionId, device2, writtenAt) {
  return { kind: "send-remark", projectId: projectId2, actionId, words: act.words, aboutVersion: act.aboutVersion, device: device2, writtenAt, picture: null, follows: act.remarkId };
}

// tsc/pilot/page/core/words.js
var STANDING_WORDS = {
  "saved-on-this-device": "Saved on this device",
  /** Added to document 01's table: not yet sent, and the device could not keep it; the only copy is in this page. */
  "waiting-to-send": "Waiting to send",
  sending: "Sending",
  received: "Received",
  "needs-your-yes": "Needs your yes",
  "being-made": "Being made",
  "ready-to-try": "Ready to try",
  "waiting-for-your-play": "Waiting for your play",
  answered: "Answered",
  confirmed: "Confirmed",
  "still-not-right": "Still not right",
  stopped: "Stopped",
  "needs-your-answer": "Waiting for your answer",
  "being-read": "Being read",
  "no-change-needed": "No change needed",
  "question-answered": "Answered",
  unsupported: "Cannot be made yet"
};
var WORDS = {
  yourGame: "Your game",
  more: "More",
  details: "Details",
  example: "Example: this card works in a later step",
  sayPlaceholder: "Tell us what you think of the game",
  correctionPlaceholder: "Say what you meant",
  correctionFor: "What you meant by:",
  noVersionYet: "No version yet.",
  cannotPlayHereYet: "it cannot be played on this page yet.",
  notKnownYet: "Not known yet.",
  loading: "Opening the game…",
  notReached: "This game could not be reached yet; the page keeps trying.",
  disconnected: "This page is no longer connected to your game. Close this tab and open your game again from the launcher. What you wrote is kept on this device.",
  unreadableAnswer: "The game answered in a way this page cannot read. Close this tab and open your game again from the launcher.",
  draftNotKept: "This device cannot keep what you write: it is lost if you close this page.",
  tooLong: "This is {amount} to send in one piece. Shorten it or split it into two remarks; Send is not available until then.",
  /** Headings of a refused entry: they say what is wrong; they are not states of a remark. */
  tooLongToSend: "Too long to send",
  couldNotBeSent: "Could not be sent",
  notAnswering: "The Mac is not answering. Your words are safe here and will be sent when it does.",
  // P2: Play, versions and acceptance.
  playingVersion: "Playing {version}",
  viewingPlaying: "Viewing {viewing} · Playing {playing}",
  playVersion: "Play {version}",
  goBackTo: "Go back to {version}",
  acceptVersion: "Accept {version}",
  acceptedHeading: "{version} · Accepted",
  acceptedSentence: "This version is accepted. You can still leave remarks, and any new paid work needs your go-ahead.",
  cannotAcceptWhileChanging: "A change is still being checked. Wait for its result before accepting.",
  cannotPlayUnavailable: "This version's files could not be checked, so it cannot be played.",
  earlierUnavailable: "An earlier version cannot be opened: its files could not be checked.",
  laterUnavailable: "A later version cannot be opened: its files could not be checked.",
  staleProject: "This changed while you were looking at it. Check the current version and try again.",
  staleForecast: "This forecast has changed. Check the current forecast before deciding.",
  staleStop: "This changed while you were looking at it. It is shown as it is now.",
  waitingBehind: "This waits for the change before it to finish.",
  versionActionSaved: "Your choice is saved on this device and is being sent.",
  // P2: the Play panel (the pipeline's two test games only).
  playOpening: "Opening the game…",
  playCannotOpen: "This version cannot be opened on this page. Your saves and charges are kept.",
  saveNone: "A new game starts: there is no saved game yet.",
  saveResumable: "Your saved game continues here.",
  saveIncompatible: "This save is from a newer version. It was kept. Play {version} to continue it.",
  saveIncompatibleNoTarget: "This save is from a newer version. It was kept.",
  shopCoins: "Coins: {coins} · A reroll costs {price}",
  reroll: "Reroll",
  cannotReroll: "Not enough coins for a reroll.",
  cardsState: "{behavior} · Round {round} · Score {score}",
  otherSaveKept: "Your {version} save is kept.",
  // P2: answering a forecast.
  goAheadUpTo: "Go ahead · up to {amount}",
  goAheadNoAmount: "Go ahead",
  notNowButton: "Not now",
  changeItButton: "Change it",
  changeItPlaceholder: "Say what should change",
  sendChange: "Send my change",
  decidedGoAhead: "Go-ahead given. This try can use up to {amount}.",
  decidedGoAheadNoAmount: "Go-ahead given.",
  decidedNotNow: "Not now: nothing has started. You can still go ahead.",
  decidedChangeIt: "Your change was saved: “{words}”. Nothing has started; a new forecast comes next.",
  forecastAnswerSaved: "Your answer is saved on this device and is being sent.",
  notAnsweringUnkept: "The Mac is not answering. Keep this page open until it says Received.",
  sayOccupied: "The Say box already holds words you have not sent.",
  finishSayFirst: "Finish what is in Say first: these words wait here",
  addAfterSay: "Add these words after what is in Say: both stay in Say",
  notConnected: "Not connected. What you send goes once the connection returns.",
  notOpenHere: "This game cannot be opened from this page right now.",
  putBack: "Put the words back in the Say box",
  costAndTime: "Cost and time:",
  attemptWorking: "Work on this change is under way.",
  attemptWaitingForVersion: "The change is made; a version you can try comes next.",
  tryingComesNext: "Trying it on this page comes next.",
  madeFrom: "{version}, made from {before}",
  nothingCharged: "Nothing has been charged for this change.",
  // Paid work: a try that cost more than he allowed.
  pausedStrip: "A try cost more than the most you allowed. Look at it before any paid work goes on.",
  pausedGoAhead: "Paid work is paused until you have looked at the try that cost too much.",
  // A pause for a stop that is not a try over the limit (a charge not yet reported, a report that differs).
  pausedStripOther: "Paid work is paused. Look at what happened before any paid work goes on.",
  pausedGoAheadOther: "Paid work is paused until you have looked at what happened.",
  chargeAgainstAllowed: "The most you allowed: {allowed} · It cost: {actual} · Over by: {over}",
  acknowledgeButton: "I have seen this",
  shortfall: "The charges are {amount} more than the money in this project.",
  rerolling: "Rerolling…",
  acceptedEarlier: "{version} was accepted earlier ({when}).",
  cannotAcceptRestoreTest: "This is a test of saved games. It has no release check, so it cannot be accepted.",
  cannotAcceptAtAll: "This version cannot be accepted.",
  playNotNow: "The game could not be opened just now.",
  nothingFromHereYet: "Nothing can be done here from this page yet.",
  // Reading his remark.
  answerButton: "Answer",
  answerPlaceholder: "Your answer",
  answerKept: "Your answer is kept on this device and will be sent.",
  yourAnswer: "Your answer: “{words}”",
  answerTo: "Answer to: “{words}”",
  changedTo: "Changed to: “{words}” · {when}",
  workedOutFrom: "Worked out from: “{words}”",
  earlierGoAheadNoLonger: "Your earlier go-ahead no longer applies.",
  readAgain: "Read it again",
  readAgainKept: "Reading it again is asked for; it is kept on this device and will be sent.",
  moveWaiting: "Waiting to be sent",
  checkAgain: "Check again",
  checking: "Checking…",
  openingVersion: "Opening {version}…",
  chargeWithinAllowed: "The most you allowed: {allowed} · It cost: {actual}",
  acceptedElsewhere: "{version} is the accepted version.",
  answerWaitedFor: "Your answer is waited for.",
  answersWaitedFor: "{count} things are waiting for your answer.",
  workedOutFor: "Worked out for {version}.",
  tooLargeToShow: "The total is larger than this page can show.",
  tryAllowedCost: "Try {n}: allowed up to {allowed}, cost {cost}.",
  tryCost: "Try {n}: cost {cost}.",
  tryLowered: "Lowered from {before} to {after}.",
  noMoneyYet: "No money has been added to this project yet.",
  cannotGoAheadHere: "Going ahead cannot be chosen on this page yet.",
  noNewPictures: "No new pictures.",
  deviceCouldNotKeep: "This device could not keep a copy. If you close this page before it says Received, this remark is lost.",
  nothingYet: "Nothing here yet. What you say appears here.",
  tookThisToMean: "I took this to mean:",
  youSaidRight: "You said this is right.",
  youMeant: "You said you meant:",
  answerSaved: "Your answer is saved on this device.",
  answerSending: "Your answer is being sent.",
  thatIsRight: "That is right",
  notWhatIMeant: "Not what I meant",
  tryAgain: "Try again",
  sendAsNew: "Send as a new remark",
  remove: "Remove",
  changes: "Changes:",
  stays: "Stays, as far as we can tell now:",
  reopens: "Opens again:",
  whichLooksRight: "Tap one to see it move.",
  onlyStill: "Only the still picture is available.",
  choose: "Choose",
  noneOfThese: "None of these",
  changed: "Changed:",
  beforeYouTry: "Before you try:",
  notChecked: "We have not checked:",
  cost: "What it cost:",
  youSaid: "You said:",
  isThatBetter: "Is that better now?",
  yes: "Yes",
  stillNotRight: "Still not right",
  differentProblem: "A different problem",
  youDecide: "You decide",
  stopHere: "Stop here",
  smallerVersion: "Try a smaller version of it",
  add: "Add",
  thisIsTheGame: "This is the game",
  agreedOn: "Agreed on",
  notAgreedYet: "Not agreed yet.",
  youPlayedBefore: "You played {version} before reading this.",
  yesMakeTheRest: "Yes, make the rest",
  changeSomething: "Change something",
  readyToKeep: "{version} is ready to keep",
  triedBy: "Tried by:",
  getACopy: "Get a copy",
  acceptAndStop: "Accept {version} and stop work",
  notYet: "Not yet",
  howToGetIt: "How to get your game:",
  whereItStands: "Where the game stands:",
  noGameToKeepYet: "Your game can be kept once a version is ready to keep.",
  checkedBy: { program: "Checked by a program", reader: "Checked by someone looking at the screen", person: "Checked by a person" },
  /** For a check that has not run: who will check it, never claiming it was checked. */
  willCheck: { program: "A program will check", reader: "Someone looking at the screen will check", person: "A person will check" },
  /** For a check with no result recorded: whose check it was, never claiming a result. */
  noResult: { program: "No result recorded for a program's check", reader: "No result recorded for a check on the screen", person: "No result recorded for a person's check" },
  result: { fine: "Fine", failed: "Checked and failed", "not-checked": "Not checked", "nothing-recorded": "Nothing recorded" },
  triedByWho: { you: "you", "newcomer-program": "a program playing as a newcomer", "new-person": "one person who had never seen it" },
  triedResult: { yes: "liked it", no: "did not like it", "not-known": "not known" }
};
var NEEDS_YOU_WORDS = {
  forecast: "Your yes is needed before this work starts.",
  choice: "Choose which of these looks right.",
  question: "A question only you can answer.",
  limit: "The limit you set has been reached.",
  agreement: "Read what the game is, and say if it is right.",
  delivery: "Your game is ready to keep."
};
var ACCEPT_FAILURE_WORDS = {
  "attempt-in-progress": {
    happened: "A change is still being checked.",
    kept: "Nothing was accepted yet.",
    canDo: "Wait for its result before accepting."
  }
};
var FORECAST_FAILURE_WORDS = {
  "attempt-in-progress": {
    happened: "This waits for the change before it to finish.",
    kept: "Your answer was not used; nothing has started.",
    canDo: "Answer again once that change is finished."
  }
};
var CHOICE_FAILURE_WORDS = {
  "same-id-different-content": {
    happened: "This could not be sent: it looks like a copy of an earlier choice from this device, but it differs from it.",
    kept: "Nothing was changed.",
    canDo: "Try again, or remove it."
  }
};
var SEND_FAILURE_WORDS = {
  "project-unknown": {
    happened: "The game did not accept this remark.",
    kept: "Your words are kept here.",
    canDo: "Try again later."
  },
  "not-found": {
    happened: "The version this remark is about is no longer available.",
    kept: "Your words are kept here.",
    canDo: "Put them back in the Say box to send them about the version shown now."
  }
};
var FAILURE_WORDS = {
  "reading-failed": {
    happened: "Your remark could not be read just now.",
    kept: "Your words are saved. Nothing has started.",
    canDo: "Try again in a moment."
  },
  "same-id-different-content": {
    happened: "This could not be sent: it looks like a copy of something sent earlier from this device, but the words or the version it is about differ.",
    kept: "Nothing was changed. Your words are kept here.",
    canDo: "You can send them as a new remark, or remove them."
  },
  "words-too-long": {
    happened: "This remark is too long to send in one piece.",
    kept: "Your words are kept here.",
    canDo: "Put them back in the Say box, shorten them or split them, and send again."
  },
  "invalid-request": {
    happened: "This page sent something the game could not read.",
    kept: "Your words are kept here.",
    canDo: "Try again; if it happens again, reload the page."
  },
  "project-unknown": {
    happened: "This game could not be found.",
    kept: "Your words are kept on this device.",
    canDo: "Try again later."
  },
  "words-empty": {
    happened: "There were no words to send.",
    kept: "Nothing was sent.",
    canDo: "Write your remark and send it again."
  },
  "not-found": {
    happened: "The remark this answers could not be found.",
    kept: "Your answer is kept on this device.",
    canDo: "Try again, or remove it."
  },
  stale: {
    happened: "Something changed before your answer arrived.",
    kept: "Your answer changed nothing.",
    canDo: "Look at the card again; it shows what stands now."
  },
  "not-available-yet": {
    happened: "This part of the page is not built yet.",
    kept: "Your words are kept here.",
    canDo: "Keep them here for now, or remove them."
  },
  "project-full": {
    happened: "The game's record is full.",
    kept: "Your words are kept here.",
    canDo: "The person running the Mac has to make room; then try again."
  },
  "version-unavailable": {
    happened: "This version's files could not be checked.",
    kept: "Your saves and charges are kept.",
    canDo: "Choose another version, or try again later."
  },
  "attempt-in-progress": {
    happened: "A change is still being made.",
    kept: "Nothing else was started.",
    canDo: "Try again once that change is finished."
  },
  "already-accepted": {
    happened: "This version is already accepted.",
    kept: "Nothing changed.",
    canDo: "There is nothing more to do here."
  },
  "forecast-not-authorized": {
    happened: "This change needs a fresh go-ahead before it can start.",
    kept: "Nothing has started and nothing was charged.",
    canDo: "Look at the forecast again and answer it."
  },
  other: {
    happened: "It could not be sent.",
    kept: "Your words are kept on this device.",
    canDo: "Try again, or remove it."
  }
};
function versionName(version) {
  return `Version ${version.number}`;
}
function aboutText(version) {
  return version === null ? "before the first version" : `about ${versionName(version)}`;
}
function withVersion(text, version) {
  return text.replace("{version}", versionName(version));
}
function dollars(cents) {
  const whole = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? `$${whole}` : `$${whole}.${String(rest).padStart(2, "0")}`;
}
var amount = (cents) => cents === null ? "not known yet" : dollars(cents);
function moneyLine(money) {
  if (money.unshowable === true)
    return WORDS.tooLargeToShow;
  if (money.spent === null && money.held === null && money.limit === null)
    return WORDS.noMoneyYet;
  const held = money.held === null || money.held > 0 ? ` · Held for work under way ${amount(money.held)}` : "";
  return `Spent ${amount(money.spent)}${held} · Left ${amount(money.left)}`;
}
var JOURNEY_WORDS = {
  idea: "An idea worth trying",
  "private-game": "A first private game",
  "finished-piece": "One finished piece and a variation",
  "whole-game": "A whole game with a finish line",
  "release-candidate": "A candidate for release",
  "accepted-delivery": "An accepted delivery",
  "later-change": "A later change"
};
function costText(estimate) {
  if (!estimate.known)
    return "not known yet";
  if (estimate.low === estimate.high)
    return `about ${dollars(estimate.low)}`;
  return `about ${dollars(estimate.low)} to ${dollars(estimate.high)}`;
}
function minutesText(minutes) {
  if (minutes < 60)
    return `${minutes} minutes`;
  if (minutes === 60)
    return "an hour";
  return `${Math.round(minutes / 60 * 2) / 2} hours`;
}
function durationText(estimate) {
  if (!estimate.known)
    return "not known yet";
  if (estimate.low === estimate.high)
    return `about ${minutesText(estimate.low)}`;
  return `about ${minutesText(estimate.low)} to ${minutesText(estimate.high)}`;
}
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function whenText(time, now) {
  const at = new Date(time);
  if (Number.isNaN(at.getTime()))
    return "";
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (sameDay(at, now))
    return `today ${clock}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(at, yesterday))
    return `yesterday ${clock}`;
  return `${at.getDate()} ${MONTHS[at.getMonth()] ?? ""} ${clock}`;
}
function howMuchTooLong(bytes, limit) {
  const over = bytes / limit - 1;
  if (over < 0.15)
    return "a little too long";
  if (over < 0.3)
    return "about a quarter too long";
  if (over < 0.45)
    return "about a third too long";
  if (over < 0.75)
    return "about half as long again as it can be";
  const times = Math.round(bytes / limit);
  return times <= 2 ? "about twice as long as it can be" : `about ${times} times as long as it can be`;
}
function chargesLine(charges, stillBeingMade) {
  if (charges.total === null)
    return WORDS.tooLargeToShow;
  if (charges.total === 0)
    return WORDS.nothingCharged;
  const tries = charges.attempts.length;
  if (stillBeingMade && tries === 1)
    return `So far this change has cost ${dollars(charges.total)}.`;
  return `This change has cost ${dollars(charges.total)} so far, in ${tries} ${tries === 1 ? "try" : "tries"}.`;
}

// tsc/pilot/page/core/play.js
var page = (text) => ({ text, from: "page" });
var sameRef = (a, b) => a !== null && b !== null && a.id === b.id && a.number === b.number;
function playingRow(project) {
  return project.delivery?.versions.find((row) => sameRef(row.version, project.playing));
}
function playArea(project, state, pendingVersionChoice, pendingMove, now) {
  const delivery = project.delivery;
  const row = playingRow(project);
  if (delivery === void 0 || row === void 0)
    return null;
  const acceptance = delivery.acceptance;
  const accepted = acceptance.status === "accepted" && sameRef(acceptance.version, row.version) && acceptance.fingerprint === row.fingerprint;
  const heading = withVersion(accepted ? WORDS.acceptedHeading : WORDS.playingVersion, row.version);
  const body = [];
  if (!accepted && acceptance.status === "accepted")
    body.push(page(withVersion(WORDS.acceptedElsewhere, acceptance.version)));
  if (accepted) {
    body.push(page(WORDS.acceptedSentence));
    for (const item of acceptance.earlier ?? []) {
      body.push(page(withVersion(WORDS.acceptedEarlier, item.version).replace("{when}", whenText(item.acceptedAt, now))));
    }
  }
  if (pendingVersionChoice)
    body.push(page(WORDS.versionActionSaved));
  const newestFirst = (a, b) => b.version.number - a.version.number;
  const later = delivery.versions.filter((item) => item.version.number > row.version.number).sort(newestFirst);
  const earlier = delivery.versions.filter((item) => item.version.number < row.version.number).sort(newestFirst);
  const playLater = later.filter((item) => item.availability === "available");
  const backTo = earlier.filter((item) => item.availability === "available");
  const choice = (item, kind) => ({
    label: withVersion(kind === "go-back" ? WORDS.goBackTo : WORDS.playVersion, item.version),
    act: { do: "version", kind, version: item.version, fingerprint: item.fingerprint, seenDeliveryRevision: delivery.revision }
  });
  const buttons = [...playLater.map((item) => choice(item, "play-version")), ...backTo.map((item) => choice(item, "go-back"))];
  const blocked = row.acceptanceBlock !== void 0 && row.acceptanceBlock !== null;
  if (!accepted && !blocked && row.measurement?.passed === true) {
    const label = withVersion(WORDS.acceptVersion, row.version);
    buttons.push(delivery.activeAttempt !== null ? { label, act: null, reason: WORDS.cannotAcceptWhileChanging } : { label, act: { do: "version", kind: "accept-game", version: row.version, fingerprint: row.fingerprint, seenDeliveryRevision: delivery.revision } });
  }
  if (buttons.length > 0)
    body.push({ row: buttons });
  const more = earlier.length > 0 && backTo.length === 0 ? [page(WORDS.earlierUnavailable)] : [];
  if (later.length > playLater.length)
    more.push(page(WORDS.laterUnavailable));
  if (blocked)
    more.push(page(row.acceptanceBlock === "save-restore-fixture" ? WORDS.cannotAcceptRestoreTest : WORDS.cannotAcceptAtAll));
  return { heading, body, more, panel: panelBlocks(project, row, state, pendingMove) };
}
function panelBlocks(project, row, state, pendingMove) {
  switch (state.kind) {
    case "none":
    case "opening":
      return [page(WORDS.playOpening)];
    case "cannot-open":
      return [page(WORDS.playCannotOpen)];
    case "not-now":
      return [page(WORDS.playNotNow), { row: [{ label: WORDS.tryAgain, act: { do: "open-play-again" } }] }];
    case "incompatible": {
      const target = project.delivery?.versions.find((item) => item.save.status === "resumable" && item.save.format === state.answer.save.format);
      const lines = [page(target === void 0 ? WORDS.saveIncompatibleNoTarget : withVersion(WORDS.saveIncompatible, target.version))];
      if (target !== void 0 && project.delivery !== void 0 && target.availability === "available" && !sameRef(target.version, row.version)) {
        lines.push({ row: [{
          label: withVersion(WORDS.playVersion, target.version),
          act: { do: "version", kind: "play-version", version: target.version, fingerprint: target.fingerprint, seenDeliveryRevision: project.delivery.revision }
        }] });
      }
      return lines;
    }
    case "open": {
      const opened = state.opened;
      const save = opened.save.status === "resumable" ? WORDS.saveResumable : WORDS.saveNone;
      const others = (project.delivery?.versions ?? []).filter((item) => !sameRef(item.version, opened.version) && item.save.status === "resumable").map((item) => page(withVersion(WORDS.otherSaveKept, item.version)));
      if (opened.view.kind === "cards") {
        const view2 = opened.view;
        return [
          page(WORDS.cardsState.replace("{behavior}", view2.behavior).replace("{round}", String(view2.round)).replace("{score}", String(view2.score))),
          page(save),
          ...others
        ];
      }
      const view = opened.view;
      const reroll = {
        do: "reroll",
        version: opened.version,
        fingerprint: opened.fingerprint,
        selectionRevision: opened.selectionRevision,
        saveRevision: opened.save.status === "incompatible" ? 0 : opened.save.revision
      };
      return [
        page(WORDS.shopCoins.replace("{coins}", String(view.coins)).replace("{price}", coins(view.rerollPriceCoins))),
        // A move still being sent shows it is working and cannot be pressed twice.
        { row: [pendingMove ? { label: WORDS.rerolling, act: null } : view.canReroll ? { label: WORDS.reroll, act: reroll } : { label: WORDS.reroll, act: null, reason: WORDS.cannotReroll }] },
        page(save),
        ...others
      ];
    }
  }
}
var coins = (n) => n === 1 ? "1 coin" : `${n} coins`;
function openedFor(state) {
  switch (state.kind) {
    case "none":
      return null;
    case "open":
      return state.opened.selectionRevision;
    default:
      return state.selectionRevision;
  }
}

// tsc/pilot/page/core/outbox.js
var PENDING_KINDS = ["send-remark", "correct-reading", "answer-forecast", "play-version", "go-back", "accept-game", "play-input", "acknowledge-stop", "retry-reading", "check-again"];
var FORMAT = 1;
function contentOf(action) {
  if (action.kind === "send-remark")
    return JSON.stringify([action.kind, action.projectId, action.words, action.aboutVersion, action.picture]);
  const { actionId: _id, ...rest } = action;
  return JSON.stringify(Object.entries(rest).sort(([a], [b]) => a < b ? -1 : 1));
}
function sameContent(a, b) {
  return contentOf(a) === contentOf(b);
}
function retryDelayMs(tries) {
  return Math.min(60, 2 ** Math.max(1, tries)) * 1e3;
}
function isPending(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const action = value;
  return typeof action.kind === "string" && PENDING_KINDS.includes(action.kind) && typeof action.actionId === "string" && typeof action.projectId === "string";
}
function isEntryState(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const state = value;
  if (state.kind === "saved" || state.kind === "sending")
    return true;
  return (state.kind === "conflict" || state.kind === "refused") && typeof state.failure?.code === "string";
}
function load(store) {
  let parsed;
  try {
    parsed = JSON.parse(store.read() ?? "null");
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null)
    return [];
  const saved = parsed;
  if (saved.format !== FORMAT || !Array.isArray(saved.entries))
    return [];
  const entries = [];
  for (const item of saved.entries) {
    if (typeof item !== "object" || item === null)
      continue;
    const entry = item;
    if (!isPending(entry.action) || !isEntryState(entry.state))
      continue;
    const wasSending = entry.state.kind === "sending";
    entries.push({
      action: entry.action,
      state: wasSending ? { kind: "saved" } : entry.state,
      tries: typeof entry.tries === "number" ? entry.tries : 0,
      unknown: wasSending || entry.unknown === true,
      keptOnDevice: true
    });
  }
  return entries;
}
var Outbox = class {
  store;
  onChange;
  list;
  flushing = false;
  again = false;
  /**
   * Promise: starts with every entry an earlier visit left on the device, in the order they were made.
   * `onChange` is called after every change of an entry, so the page can show "Sending" while it lasts.
   */
  constructor(store, onChange = () => {
  }) {
    this.store = store;
    this.onChange = onChange;
    this.list = load(store);
  }
  /** Promise: the entries in the order they were made. */
  entries() {
    return this.list;
  }
  /**
   * Promise: keeps the action on the device when the device allows it, and otherwise keeps it in this page marked as
   * not kept on the device; nothing is sent before that is settled. The same id with the same content returns the
   * entry already there; the same id with other content is never dropped silently: it comes back as "id-taken",
   * with the outbox unchanged.
   */
  add(action) {
    const existing = this.find(action.actionId);
    if (existing !== void 0) {
      return sameContent(existing.action, action) ? { kind: "already-there", entry: existing } : { kind: "id-taken", existing };
    }
    if (action.kind !== "send-remark") {
      const twin = this.list.find((entry) => (entry.state.kind === "saved" || entry.state.kind === "sending") && sameContent(entry.action, action));
      if (twin !== void 0)
        return { kind: "already-there", entry: twin };
    }
    this.list = [...this.list, { action, state: { kind: "saved" }, tries: 0, unknown: false, keptOnDevice: true }];
    this.persist();
    return { kind: "added", entry: this.find(action.actionId) };
  }
  /** Promise: takes an entry out of the outbox. Used for "Remove" on an entry that could not be sent. */
  remove(actionId) {
    this.list = this.list.filter((entry) => entry.action.actionId !== actionId);
    this.persist();
  }
  /** Promise: an entry that was refused or in conflict goes back to "Saved on this device", to be sent by the next flush. */
  tryAgain(actionId) {
    this.replace(actionId, { state: { kind: "saved" } });
    this.persist();
  }
  /**
   * Promise: sends the entry's words again under a new id, as a new remark; the old entry is removed.
   * Used after a conflict, where the old id is already taken by other words.
   */
  sendAsNew(actionId, newId2) {
    const entry = this.find(actionId);
    if (entry === void 0 || this.find(newId2) !== void 0)
      return;
    this.add({ ...entry.action, actionId: newId2 });
    this.list = this.list.filter((item) => item !== entry);
    this.persist();
  }
  /**
   * Promise: tries each entry that is "Saved on this device", in order, once.
   * An answer removes the entry (receipt) or marks it (conflict, refusal); no answer puts it back to
   * "Saved on this device" and stops this flush, since the connection is likely down.
   * An entry whose earlier try got no answer is first looked up by its id, so a remark the backend
   * already saved with the same content is recovered without sending it again; otherwise it is sent again, unchanged.
   * Never rejects, even when the device store or the page's `onChange` throws: an entry then stays as the answer left
   * it, marked as not kept on the device, and the next flush tries again. A flush called while one runs makes the
   * running one go round again.
   */
  async flush(backend2) {
    if (this.flushing) {
      this.again = true;
      return [];
    }
    this.flushing = true;
    const delivered2 = [];
    try {
      do {
        this.again = false;
        for (const entry of [...this.list]) {
          if (entry.state.kind !== "saved")
            continue;
          const result = await this.tryOne(backend2, entry);
          if (result === "no-answer") {
            this.again = false;
            break;
          }
          if (result !== null)
            delivered2.push(result);
        }
      } while (this.again);
    } finally {
      this.flushing = false;
    }
    return delivered2;
  }
  async tryOne(backend2, entry) {
    const id = entry.action.actionId;
    this.replace(id, { state: { kind: "sending" } });
    this.persist();
    try {
      const outcome = await send(backend2, entry);
      if (outcome.kind === "delivered") {
        this.list = this.list.filter((item) => item.action.actionId !== id);
        this.persist();
        return { actionId: id, remark: outcome.remark, project: outcome.project, played: outcome.played, needsRefresh: outcome.needsRefresh, stale: outcome.stale };
      }
      this.replace(id, { state: outcome.state, unknown: false });
      this.persist();
      return null;
    } catch (error) {
      if (error instanceof Disconnected) {
        this.replace(id, { state: { kind: "saved" } });
        this.persist();
        return "no-answer";
      }
      this.replace(id, { state: { kind: "saved" }, tries: entry.tries + 1, unknown: true });
      this.persist();
      return "no-answer";
    }
  }
  find(actionId) {
    return this.list.find((entry) => entry.action.actionId === actionId);
  }
  replace(actionId, change) {
    this.list = this.list.map((entry) => entry.action.actionId === actionId ? { ...entry, ...change } : entry);
  }
  /**
   * Writes the outbox to the device and marks every entry with whether that worked. A store that throws counts as a
   * store that refused; an `onChange` that throws is the page's own failure and changes nothing here.
   */
  persist() {
    let kept;
    try {
      kept = this.store.write(JSON.stringify({ format: FORMAT, entries: this.list }));
    } catch {
      kept = false;
    }
    if (this.list.some((entry) => entry.keptOnDevice !== kept))
      this.list = this.list.map((entry) => ({ ...entry, keptOnDevice: kept }));
    try {
      this.onChange();
    } catch {
    }
    return kept;
  }
};
var delivered = (fields) => ({
  kind: "delivered",
  remark: fields.remark ?? null,
  project: fields.project ?? null,
  played: fields.played ?? null,
  needsRefresh: fields.needsRefresh ?? false,
  stale: fields.stale ?? false
});
function sameVersion(a, b) {
  return a === null || b === null ? a === b : a.id === b.id && a.number === b.number;
}
function belongsTo(remark2, action) {
  return remark2.id === action.actionId && remark2.words === action.words && sameVersion(remark2.aboutVersion, action.aboutVersion) && remark2.follows === (action.follows ?? null);
}
async function send(backend2, entry) {
  const action = entry.action;
  switch (action.kind) {
    case "send-remark": {
      if (entry.unknown) {
        const found = await backend2.lookUpRemark({ kind: "look-up-remark", projectId: action.projectId, actionId: action.actionId });
        if (found.outcome === "found" && belongsTo(found.remark, action))
          return delivered({ remark: found.remark });
        if (found.outcome === "refused")
          throw new NoAnswer("a look-up that can say whether the remark was stored");
      }
      const answer = await backend2.sendRemark(action);
      if (answer.outcome === "received") {
        if (!belongsTo(answer.remark, action))
          throw new NoAnswer("a receipt for this remark");
        return delivered({ remark: answer.remark });
      }
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "correct-reading": {
      const answer = await backend2.correctReading(action);
      if ((answer.outcome === "done" || answer.outcome === "stale") && answer.remark.id !== action.remarkId) {
        throw new NoAnswer("an answer about this remark");
      }
      if (answer.outcome === "done")
        return delivered({ remark: answer.remark });
      if (answer.outcome === "stale")
        return delivered({ remark: answer.remark, needsRefresh: true });
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "answer-forecast": {
      const answer = await backend2.answerForecast(action);
      if (answer.outcome === "done") {
        if (answer.remark.forecastDecision?.actionId !== action.actionId)
          throw new NoAnswer("an answer to this forecast");
        return delivered({ remark: answer.remark });
      }
      if (answer.outcome === "stale")
        return delivered({ remark: answer.remark, needsRefresh: true, stale: true });
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "play-version":
    case "go-back":
    case "accept-game": {
      const answer = action.kind === "play-version" ? await backend2.playVersion(action) : action.kind === "go-back" ? await backend2.goBack(action) : await backend2.acceptGame(action);
      if (answer.outcome === "done" || answer.outcome === "stale") {
        if (answer.project.id !== action.projectId)
          throw new NoAnswer("an answer about this project");
        return delivered({ project: answer.project, stale: answer.outcome === "stale" });
      }
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "retry-reading": {
      const answer = await backend2.retryReading(action);
      if ((answer.outcome === "done" || answer.outcome === "stale") && answer.remark.id !== action.remarkId)
        throw new NoAnswer("an answer about this remark");
      if (answer.outcome === "done")
        return delivered({ remark: answer.remark, needsRefresh: true });
      if (answer.outcome === "stale")
        return delivered({ remark: answer.remark, needsRefresh: true, stale: true });
      if (answer.outcome === "refused" && answer.failure.code === "reading-failed")
        return delivered({ needsRefresh: true });
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "check-again": {
      const answer = await backend2.checkAgain(action);
      if ((answer.outcome === "done" || answer.outcome === "stale") && answer.remark.id !== action.remarkId)
        throw new NoAnswer("an answer about this remark");
      if (answer.outcome === "done")
        return delivered({ remark: answer.remark, needsRefresh: true });
      if (answer.outcome === "stale")
        return delivered({ remark: answer.remark, needsRefresh: true, stale: true });
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "acknowledge-stop": {
      const answer = await backend2.acknowledgeStop(action);
      if ((answer.outcome === "done" || answer.outcome === "stale") && answer.remark.id !== action.remarkId)
        throw new NoAnswer("an answer about this remark");
      if (answer.outcome === "done")
        return delivered({ remark: answer.remark, needsRefresh: true });
      if (answer.outcome === "stale")
        return delivered({ remark: answer.remark, needsRefresh: true, stale: true });
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
    case "play-input": {
      const answer = await backend2.playInput(action);
      if (answer.outcome === "played") {
        const { outcome: _outcome, ...played } = answer;
        if (!sameVersion(played.version, action.version) || played.fingerprint !== action.fingerprint)
          throw new NoAnswer("the game this move was for");
        return delivered({ played });
      }
      if (answer.outcome === "stale") {
        if (answer.project.id !== action.projectId)
          throw new NoAnswer("an answer about this project");
        return delivered({ project: answer.project, stale: true });
      }
      return { kind: "kept", state: { kind: answer.outcome, failure: answer.failure } };
    }
  }
}

// tsc/pilot/page/core/cards.js
function buttonsOf(blocks) {
  return blocks.flatMap((block) => "row" in block ? block.row : []);
}
var EMPTY2 = { body: [], more: [], details: [] };
var pageLine = (text) => ({ text, from: "page" });
var conductor = (sentence) => ({ text: sentence.text, from: "conductor" });
var example = (label) => ({ label, act: null });
function join(parts) {
  return {
    body: parts.flatMap((part) => part.body),
    more: parts.flatMap((part) => part.more),
    details: parts.flatMap((part) => part.details)
  };
}
var QUOTE_SHORT = 280;
function quoteOf(words) {
  if (words.length <= QUOTE_SHORT)
    return { quote: words, more: [] };
  return { quote: `${words.slice(0, QUOTE_SHORT)}…`, more: [{ text: words, from: "creator" }] };
}
function listPart(label, items) {
  if (items.length === 0)
    return EMPTY2;
  const texts = items.map((item) => item.text);
  const line = (shown) => ({ text: `${label} ${shown.join("; ")}`, from: "conductor" });
  return { ...EMPTY2, body: [line(texts.slice(0, 3))], more: texts.length > 3 ? [line(texts)] : [] };
}
function wholeList(label, items) {
  return items.length === 0 ? [] : [{ text: `${label} ${items.map((item) => item.text).join("; ")}`, from: "conductor" }];
}
function failureWords(entry, code) {
  const known = (table) => code in table ? table[code] : void 0;
  const kind = entry.action.kind;
  const own = kind === "send-remark" ? known(SEND_FAILURE_WORDS) : kind === "accept-game" ? known(ACCEPT_FAILURE_WORDS) : kind === "answer-forecast" ? known(FORECAST_FAILURE_WORDS) : void 0;
  const choice = kind === "send-remark" || kind === "correct-reading" ? void 0 : known(CHOICE_FAILURE_WORDS);
  return own ?? choice ?? known(FAILURE_WORDS) ?? FAILURE_WORDS.other;
}
function forwardBlocks(entry, code, say2) {
  const id = entry.action.actionId;
  const remove = { label: WORDS.remove, act: { do: "remove", actionId: id } };
  if (entry.state.kind === "conflict") {
    return [{ row: [{ label: entry.action.kind === "send-remark" ? WORDS.sendAsNew : WORDS.tryAgain, act: { do: "send-as-new", actionId: id } }, remove] }];
  }
  if (entry.action.kind === "send-remark" && (code === "words-too-long" || code === "not-found")) {
    const sameVersion2 = code !== "not-found";
    if (say2 === "nothing")
      return [{ row: [{ label: WORDS.putBack, act: { do: "put-back", actionId: id, sameVersion: sameVersion2, how: "into-empty-say" } }, remove] }];
    const choices = [{ label: WORDS.finishSayFirst, act: { do: "finish-say-first" } }];
    if (say2 === "words")
      choices.push({ label: WORDS.addAfterSay, act: { do: "put-back", actionId: id, sameVersion: sameVersion2, how: "after-what-is-in-say" } });
    return [{ row: choices }, { row: [remove] }];
  }
  return [{ row: [{ label: WORDS.tryAgain, act: { do: "try-again", actionId: id } }, remove] }];
}
function entryWords(entry) {
  const action = entry.action;
  switch (action.kind) {
    case "send-remark":
      return action.words;
    case "correct-reading":
      return action.verdict.kind === "right" ? WORDS.thatIsRight : action.verdict.words;
    case "answer-forecast":
      return action.answer.kind === "go-ahead" ? WORDS.goAheadNoAmount : action.answer.kind === "not-now" ? WORDS.notNowButton : action.answer.words;
    case "play-version":
      return withVersion(WORDS.playVersion, action.version);
    case "go-back":
      return withVersion(WORDS.goBackTo, action.version);
    case "accept-game":
      return withVersion(WORDS.acceptVersion, action.version);
    case "play-input":
      return `${WORDS.reroll} · ${versionName(action.version)}`;
    case "acknowledge-stop":
      return WORDS.acknowledgeButton;
    case "check-again":
      return WORDS.checkAgain;
    case "retry-reading":
      return WORDS.readAgain;
  }
}
function failureBlocks(entry, code, say2) {
  const failure = failureWords(entry, code);
  const kept = entry.keptOnDevice ? failure.kept : WORDS.deviceCouldNotKeep;
  const choosing = entry.action.kind === "send-remark" && (code === "words-too-long" || code === "not-found") && say2 !== "nothing";
  return [pageLine(failure.happened), pageLine(kept), pageLine(choosing ? WORDS.sayOccupied : failure.canDo), ...forwardBlocks(entry, code, say2)];
}
function refusalHeading(entry, code) {
  return entry.action.kind === "send-remark" && code === "words-too-long" ? WORDS.tooLongToSend : WORDS.couldNotBeSent;
}
var NOT_ANSWERING_AFTER_TRIES = 5;
function entryCard(entry, now, say2 = "nothing", pageIsQuiet = true) {
  const action = entry.action;
  const words = entryWords(entry);
  const state = entry.state;
  const failed = state.kind === "conflict" || state.kind === "refused";
  const standing = failed ? refusalHeading(entry, state.failure.code) : state.kind === "sending" ? STANDING_WORDS.sending : entry.keptOnDevice ? STANDING_WORDS["saved-on-this-device"] : STANDING_WORDS["waiting-to-send"];
  const about = action.kind === "send-remark" ? ` · ${aboutText(action.aboutVersion)}` : "";
  const body = failed ? failureBlocks(entry, state.failure.code, say2) : entry.keptOnDevice ? [] : [pageLine(WORDS.deviceCouldNotKeep)];
  if (!failed && pageIsQuiet && entry.tries >= NOT_ANSWERING_AFTER_TRIES) {
    body.push(pageLine(entry.keptOnDevice ? WORDS.notAnswering : WORDS.notAnsweringUnkept));
  }
  return {
    id: `device-${action.actionId}`,
    heading: standing + about,
    when: action.kind === "send-remark" ? whenText(action.writtenAt, now) : "",
    quote: quoteOf(words).quote,
    body,
    more: quoteOf(words).more,
    details: [],
    example: false
  };
}
function remarkCard(remark2, pendingAnswer, canAnswerReading2, now, context = NO_CONTEXT) {
  const reading = readingPart(remark2, pendingAnswer, canAnswerReading2);
  const parts = [wordsPart(remark2, now, context), reading];
  const attempt = context.delivery?.activeAttempt ?? null;
  if (isWaitingBehind(remark2, attempt)) {
    parts.push({ ...EMPTY2, body: [pageLine(WORDS.waitingBehind)] });
  }
  if (remark2.current !== null) {
    const step = remark2.current;
    switch (step.kind) {
      case "forecast": {
        const own = attempt !== null && attempt.remarkId === remark2.id && attempt.state !== "waiting-for-charge" ? attempt.state : void 0;
        parts.push(forecastPart(step.forecast, remark2, step.attemptStage ?? own, context));
        break;
      }
      case "choice":
        parts.push(choicePart(step.choice));
        break;
      case "version":
        parts.push(versionPart(step.version, remark2.charges !== void 0, context));
        break;
      case "closing-question":
        parts.push(closingPart(remark2));
        break;
      case "question":
        parts.push(questionPart(step.question));
        break;
      case "stop":
        parts.push(stopPart(step.stop, remark2, context));
        break;
      case "clarification":
        parts.push(clarificationPart(step.question, remark2, context));
        break;
      // Finished and calm: the backend's sentence, and no button that pretends otherwise.
      case "no-change":
      case "unsupported":
        parts.push({ ...EMPTY2, body: [conductor(step.message)] });
        break;
    }
  }
  parts.push(chargesPart(remark2));
  const answerable = remark2.current?.kind === "forecast" && remark2.current.forecast.canRecordGoAhead;
  return {
    id: remark2.id,
    heading: `${answerable ? STANDING_WORDS["needs-your-answer"] : STANDING_WORDS[remark2.standing]} · ${aboutText(remark2.aboutVersion)}`,
    when: whenText(remark2.receivedAt, now),
    ...join([{ ...EMPTY2, more: quoteOf(remark2.words).more }, ...parts]),
    quote: quoteOf(remark2.words).quote,
    example: remark2.current !== null || buttonsOf(reading.body).length > 0
  };
}
function wordsPart(remark2, now, context) {
  const lines = (remark2.changes ?? []).map((change) => pageLine(WORDS.changedTo.replace("{words}", change.words).replace("{when}", whenText(change.at, now))));
  const asked = remark2.follows === null ? void 0 : context.remarks?.get(remark2.follows);
  if (asked !== void 0 && asked.current?.kind === "clarification")
    lines.unshift(pageLine(WORDS.answerTo.replace("{words}", asked.current.question.text)));
  if ((remark2.earlierForecastDecisions ?? []).some((decision) => decision.answer.kind === "go-ahead"))
    lines.push(pageLine(WORDS.earlierGoAheadNoLonger));
  return { ...EMPTY2, body: lines };
}
function clarificationPart(question, remark2, context) {
  const answer = [...context.remarks?.values() ?? []].find((item) => item.follows === remark2.id);
  if (answer !== void 0)
    return { ...EMPTY2, body: [conductor(question), pageLine(WORDS.yourAnswer.replace("{words}", answer.words))] };
  const waiting = context.pending.find((entry) => entry.action.kind === "send-remark" && entry.action.follows === remark2.id);
  if (waiting !== void 0 && waiting.action.kind === "send-remark") {
    return { ...EMPTY2, body: [conductor(question), pageLine(WORDS.yourAnswer.replace("{words}", waiting.action.words)), pageLine(WORDS.answerKept)] };
  }
  if (remark2.standing !== "needs-your-answer")
    return { ...EMPTY2, body: [conductor(question)] };
  return { ...EMPTY2, body: [conductor(question), { row: [{ label: WORDS.answerButton, act: { do: "answer-question", remarkId: remark2.id, aboutVersion: remark2.aboutVersion } }] }] };
}
function chargesPart(remark2) {
  const charges = remark2.charges;
  if (charges === void 0)
    return EMPTY2;
  const line = pageLine(chargesLine(charges, remark2.standing === "being-made"));
  const details = charges.attempts.flatMap((attempt, index) => [
    pageLine((attempt.authorized === void 0 ? WORDS.tryCost : WORDS.tryAllowedCost).replace("{n}", String(index + 1)).replace("{allowed}", dollars(attempt.authorized ?? 0)).replace("{cost}", dollars(attempt.charged))),
    ...attempt.adjustmentNotice === void 0 ? [] : [conductor(attempt.adjustmentNotice)],
    ...(attempt.adjustments ?? []).map((change) => pageLine(WORDS.tryLowered.replace("{before}", dollars(change.before)).replace("{after}", dollars(change.after))))
  ]);
  const amountsShown = remark2.current?.kind === "stop" && remark2.current.stop.charge !== void 0 && charges.attempts.length === 1;
  return { body: amountsShown ? [] : [line], more: [], details };
}
function readingPart(remark2, pendingAnswer, canAnswer) {
  const reading = remark2.reading;
  if (reading === null)
    return EMPTY2;
  const body = [{ text: `${WORDS.tookThisToMean} ${reading.sentence.text}`, from: "conductor" }];
  if (pendingAnswer !== void 0) {
    const state = pendingAnswer.state;
    if (state.kind === "conflict" || state.kind === "refused")
      body.push(...failureBlocks(pendingAnswer, state.failure.code, "nothing"));
    else
      body.push(pageLine(state.kind === "sending" ? WORDS.answerSending : WORDS.answerSaved));
  } else if (reading.creatorSaid.kind === "right") {
    body.push(pageLine(WORDS.youSaidRight));
  } else if (reading.creatorSaid.kind === "not-what-i-meant") {
    body.push(pageLine(WORDS.youMeant), { text: reading.creatorSaid.words, from: "creator" });
  } else if (canAnswer) {
    body.push({ row: [
      { label: WORDS.thatIsRight, act: { do: "reading-right", remarkId: remark2.id, revision: remark2.revision } },
      { label: WORDS.notWhatIMeant, act: { do: "reading-wrong", remarkId: remark2.id, revision: remark2.revision, words: remark2.words } }
    ] });
  }
  return { ...EMPTY2, body };
}
function checkLine(check) {
  const what = check.what.text;
  switch (check.result) {
    case "not-checked":
      return { text: `${WORDS.willCheck[check.by]}: ${what}`, from: "conductor" };
    case "nothing-recorded":
      return { text: `${WORDS.noResult[check.by]}: ${what}`, from: "conductor" };
    default:
      return { text: `${WORDS.checkedBy[check.by]}: ${what} (${WORDS.result[check.result]})`, from: "conductor" };
  }
}
var WAITING_FOR_HIM = ["received", "needs-your-yes"];
function forecastPart(forecast, remark2, stage, context) {
  const valueLine = forecast.valueChange === null ? [] : [{
    text: `${forecast.valueChange.what.text}: from ${forecast.valueChange.oldValue} to ${forecast.valueChange.newValue}`,
    from: "conductor"
  }];
  const changesShownByValue = forecast.path === "one-value" && forecast.valueChange !== null;
  const changes = wholeList(WORDS.changes, forecast.changes);
  const facts = [
    ...changesShownByValue ? [] : changes,
    ...wholeList(WORDS.stays, forecast.stays),
    ...wholeList(WORDS.reopens, forecast.reopens)
  ];
  const details = [
    pageLine(`Path: ${forecast.path}`),
    pageLine(`Pictures to make: ${forecast.picturesToMake}`),
    pageLine(`Allowance left: ${forecast.allowanceLeft === null ? "not known yet" : dollars(forecast.allowanceLeft)}`),
    ...forecast.checksTouched.map((check) => pageLine(`Check: ${check.internalName}`))
  ];
  const pictures = forecast.picturesToMake === 0 ? WORDS.noNewPictures : `New pictures: ${forecast.picturesToMake}`;
  const more = [...changesShownByValue ? changes : [], ...forecast.checksTouched.map(checkLine), pageLine(pictures)];
  const upTo = forecast.cost.known ? dollars(forecast.cost.high) : null;
  const basis = [
    ...forecast.askedAgain === void 0 ? [] : [conductor(forecast.askedAgain)],
    // Worked out for another version than the one he was looking at when he wrote (the heading keeps that one).
    ...sameRef2(forecast.forVersion, remark2.aboutVersion) ? [] : [pageLine(withVersion(WORDS.workedOutFor, forecast.forVersion))],
    ...forecast.fromWords === void 0 || forecast.fromWords === remark2.words ? [] : [pageLine(WORDS.workedOutFrom.replace("{words}", forecast.fromWords))]
  ];
  const decision = [...basis, ...decisionLine(remark2, forecast, upTo)];
  const deciding = forecast.canRecordGoAhead || WAITING_FOR_HIM.includes(remark2.standing);
  if (!deciding) {
    const stageLine = stage === void 0 ? [] : [pageLine(stage === "working" ? WORDS.attemptWorking : WORDS.attemptWaitingForVersion)];
    return { body: [...valueLine, ...stageLine, ...decision, ...changesShownByValue ? [] : changes], more, details };
  }
  if (!forecast.yesNeeded.needed)
    return { ...EMPTY2, details: [...valueLine, ...facts, ...more, ...details] };
  const costAndTime = !forecast.cost.known && !forecast.time.known ? costText(forecast.cost) : `${costText(forecast.cost)} · ${durationText(forecast.time)}`;
  return {
    body: [
      ...valueLine,
      conductor(forecast.yesNeeded.why),
      pageLine(`${WORDS.costAndTime} ${costAndTime}`),
      ...answerBlocks(forecast, remark2, upTo, context),
      ...decision,
      ...facts
    ],
    more,
    details
  };
}
function isWaitingBehind(remark2, attempt) {
  if (remark2.waitingForAttempt !== void 0 && remark2.waitingForAttempt !== null)
    return true;
  return attempt !== null && attempt.remarkId !== remark2.id && remark2.current === null && remark2.standing === "received";
}
function answerBlocks(forecast, remark2, upTo, context) {
  const waiting = context.pending.some((entry) => entry.action.kind === "answer-forecast" && entry.action.forecastId === forecast.id && (entry.state.kind === "saved" || entry.state.kind === "sending"));
  if (waiting)
    return [pageLine(WORDS.forecastAnswerSaved)];
  const row = context.delivery?.versions.find((item) => sameRef2(item.version, forecast.forVersion));
  if (!forecast.canRecordGoAhead && isWaitingBehind(remark2, context.delivery?.activeAttempt ?? null))
    return [];
  if (!forecast.canRecordGoAhead || row === void 0)
    return [pageLine(WORDS.cannotGoAheadHere)];
  const base = { do: "forecast", forecastId: forecast.id, forVersion: forecast.forVersion, fingerprint: row.fingerprint, seenRemarkRevision: remark2.revision };
  const goAheadLabel = upTo === null ? WORDS.goAheadNoAmount : WORDS.goAheadUpTo.replace("{amount}", upTo);
  const buttons = [context.paused === true ? { label: goAheadLabel, act: null, reason: context.pausedWhy ?? WORDS.pausedGoAhead } : { label: goAheadLabel, act: { ...base, answer: { kind: "go-ahead" } } }];
  if (remark2.forecastDecision?.answer.kind !== "not-now")
    buttons.push({ label: WORDS.notNowButton, act: { ...base, answer: { kind: "not-now" } } });
  buttons.push({ label: WORDS.changeItButton, act: { ...base, answer: { kind: "open-change-it" } } });
  return [{ row: buttons }];
}
function decisionLine(remark2, forecast, upTo) {
  const decision = remark2.forecastDecision;
  if (decision === void 0 || decision.forecastId !== forecast.id)
    return [];
  switch (decision.answer.kind) {
    case "go-ahead":
      return [pageLine(upTo === null ? WORDS.decidedGoAheadNoAmount : WORDS.decidedGoAhead.replace("{amount}", upTo))];
    case "not-now":
      return [pageLine(WORDS.decidedNotNow)];
    case "change-it":
      return [pageLine(WORDS.decidedChangeIt.replace("{words}", decision.answer.words))];
  }
}
function choicePart(choice) {
  const allMove = choice.alternatives.every((alternative) => alternative.moving !== null);
  const body = [
    conductor(choice.question),
    pageLine(`${choice.alternatives.map((alternative) => alternative.label).join(" · ")}: ${allMove ? WORDS.whichLooksRight : WORDS.onlyStill}`)
  ];
  if (choice.sameScene !== null)
    body.push(conductor(choice.sameScene));
  body.push({ row: [
    ...choice.alternatives.map((alternative) => example(`${WORDS.choose} ${alternative.label}`)),
    example(WORDS.noneOfThese)
  ] });
  return {
    body,
    more: [],
    details: choice.alternatives.flatMap((alternative) => [alternative.still, alternative.moving]).flatMap((file) => file === null ? [] : [pageLine(`${file.path} ${file.sha256}`)])
  };
}
function versionPart(version, chargesShown, context) {
  const name = version.before === null ? versionName(version.ref) : WORDS.madeFrom.replace("{version}", versionName(version.ref)).replace("{before}", versionName(version.before));
  const cost = chargesShown ? [] : [pageLine(`${WORDS.cost} ${version.cost === null ? "not known yet" : dollars(version.cost)}`)];
  return join([
    { ...EMPTY2, body: [pageLine(name), ...viewingLine(version.ref, context)] },
    listPart(WORDS.changed, version.changed),
    listPart(WORDS.beforeYouTry, version.faults),
    listPart(WORDS.notChecked, version.notChecked),
    {
      body: playControl(version.ref, context),
      more: [...version.checks.map(checkLine), ...cost],
      details: [
        pageLine(`State: ${version.state}`),
        ...version.checks.map((check) => pageLine(`Check: ${check.internalName}`)),
        ...version.files.map((file) => pageLine(`${file.path} ${file.sha256}`))
      ]
    }
  ]);
}
function closingPart(remark2) {
  return {
    ...EMPTY2,
    body: [
      pageLine(`${WORDS.youSaid} “${remark2.words}”. ${WORDS.isThatBetter}`),
      { row: [example(WORDS.yes), example(WORDS.stillNotRight), example(WORDS.differentProblem)] }
    ]
  };
}
function questionPart(question) {
  const row = question.answers.map((answer) => example(`${answer.label.text}: ${answer.leadsTo.text}`));
  if (question.youDecide.allowed)
    row.push(example(WORDS.youDecide));
  return {
    body: [conductor(question.question), { row }],
    more: [],
    details: question.youDecide.allowed ? [pageLine(`Default answer: ${question.youDecide.defaultAnswerId}`)] : []
  };
}
function stopPart(stop, remark2, context) {
  const label = (option) => {
    switch (option.kind) {
      case "stop-here":
        return WORDS.stopHere;
      case "smaller-version":
        return WORDS.smallerVersion;
      case "add-money":
        return `${WORDS.add} ${dollars(option.amount)}`;
    }
  };
  const charge = stop.charge === void 0 ? [] : [pageLine((stop.charge.overrun > 0 ? WORDS.chargeAgainstAllowed : WORDS.chargeWithinAllowed).replace("{allowed}", dollars(stop.charge.authorized)).replace("{actual}", dollars(stop.charge.actual)).replace("{over}", dollars(stop.charge.overrun)))];
  const known = stop.options.filter(isKnownStopOption);
  const acknowledge = known.find((option) => option.kind === "acknowledge");
  const retry = known.find((option) => option.kind === "retry");
  const others = known.filter((option) => option.kind !== "acknowledge" && option.kind !== "retry" && option.kind !== "retry-reading" && option.kind !== "check-again");
  const blocks = [];
  const readAgain = known.find((option) => option.kind === "retry-reading");
  if (readAgain !== void 0) {
    const waiting = context.pending.some((entry) => entry.action.kind === "retry-reading" && entry.action.stopId === stop.id && (entry.state.kind === "saved" || entry.state.kind === "sending"));
    blocks.push(waiting ? pageLine(WORDS.readAgainKept) : { row: [{ label: WORDS.readAgain, act: { do: "retry-reading", remarkId: remark2.id, stopId: stop.id, seenRemarkRevision: remark2.revision } }] });
    blocks.push(conductor(readAgain.text));
  }
  if (retry !== void 0)
    blocks.push(...goAheadOnly(retry.forecast, remark2, context));
  if (acknowledge !== void 0) {
    const waiting = context.pending.some((entry) => entry.action.kind === "acknowledge-stop" && entry.action.stopId === stop.id && (entry.state.kind === "saved" || entry.state.kind === "sending"));
    if (waiting)
      blocks.push(pageLine(WORDS.forecastAnswerSaved));
    else
      blocks.push({ row: [{ label: WORDS.acknowledgeButton, act: { do: "acknowledge", remarkId: remark2.id, stopId: stop.id, seenRemarkRevision: remark2.revision } }] });
    blocks.push(conductor(acknowledge.text));
  }
  const checkAgain = known.find((option) => option.kind === "check-again");
  if (checkAgain !== void 0) {
    const waiting = context.pending.some((entry) => entry.action.kind === "check-again" && entry.action.stopId === stop.id && (entry.state.kind === "saved" || entry.state.kind === "sending"));
    blocks.push({ row: [waiting ? { label: WORDS.checking, act: null } : { label: WORDS.checkAgain, act: { do: "check-again", remarkId: remark2.id, stopId: stop.id, seenRemarkRevision: remark2.revision } }] });
    blocks.push(conductor(checkAgain.text));
  }
  if (others.length > 0)
    blocks.push({ row: others.map((option) => example(`${label(option)}: ${option.leadsTo.text}`)) });
  if (known.length < stop.options.length)
    blocks.push(pageLine(WORDS.nothingFromHereYet));
  return { ...EMPTY2, body: [...charge, conductor(stop.happened), conductor(stop.kept), ...blocks] };
}
function goAheadOnly(forecast, remark2, context) {
  const blocks = answerBlocks(forecast, remark2, forecast.cost.known ? dollars(forecast.cost.high) : null, context);
  return blocks.map((block) => "row" in block ? { row: block.row.slice(0, 1) } : block);
}
function agreementCard(agreement, now) {
  const played = agreement.playedBeforeReading === null ? [] : [pageLine(withVersion(WORDS.youPlayedBefore, agreement.playedBeforeReading))];
  const answer = agreement.agreed ? [pageLine(`${WORDS.agreedOn} ${whenText(agreement.date, now)}`)] : [{ row: [example(WORDS.yesMakeTheRest), example(WORDS.changeSomething), example(WORDS.stopHere)] }];
  return {
    id: `agreement-${agreement.id}`,
    heading: WORDS.thisIsTheGame,
    when: whenText(agreement.date, now),
    quote: null,
    body: [conductor(agreement.summary), ...played, ...answer],
    more: [{ text: agreement.fullText, from: "conductor" }],
    details: [],
    example: true
  };
}
function finishedCard(finished) {
  const tried = finished.triedBy.map((entry) => `${WORDS.triedByWho[entry.who]} (${WORDS.triedResult[entry.result]})`).join(" · ");
  return {
    id: "finished",
    heading: withVersion(WORDS.readyToKeep, finished.version),
    when: "",
    quote: null,
    body: [
      pageLine(`${WORDS.triedBy} ${tried}`),
      { row: [example(WORDS.getACopy), example(withVersion(WORDS.acceptAndStop, finished.version)), example(WORDS.notYet)] }
    ],
    more: [],
    details: [pageLine(`Tested fingerprint: ${finished.testedSha256}`)],
    example: true
  };
}
var NO_CONTEXT = { delivery: null, playing: null, pending: [] };
var sameRef2 = (a, b) => a !== null && b !== null && a.id === b.id && a.number === b.number;
function viewingLine(ref, context) {
  if (context.delivery === null || context.playing === null || sameRef2(ref, context.playing))
    return [];
  return [pageLine(WORDS.viewingPlaying.replace("{viewing}", versionName(ref)).replace("{playing}", versionName(context.playing)))];
}
function playControl(ref, context) {
  const delivery = context.delivery;
  if (delivery === null)
    return [pageLine(WORDS.tryingComesNext)];
  const row = delivery.versions.find((item) => sameRef2(item.version, ref));
  if (row === void 0 || sameRef2(ref, context.playing))
    return [];
  const label = withVersion(WORDS.playVersion, ref);
  if (row.availability !== "available")
    return [{ row: [{ label, act: null, reason: WORDS.cannotPlayUnavailable }] }];
  return [{ row: [{ label, act: { do: "version", kind: "play-version", version: ref, fingerprint: row.fingerprint, seenDeliveryRevision: delivery.revision } }] }];
}

// tsc/pilot/page/core/screen.js
function byReceivedInstant(a, b) {
  const at = (remark2) => {
    const time = Date.parse(remark2.receivedAt);
    return Number.isNaN(time) ? 0 : time;
  };
  return at(b) - at(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function buildScreen(input) {
  const { view, entries, now, draft: draft2 } = input;
  const remarks = view === null ? [] : [...view.remarks.values()].sort(byReceivedInstant);
  const answers = new Map(entries.flatMap((entry) => entry.action.kind === "correct-reading" ? [[entry.action.remarkId, entry]] : []));
  const pageNotice = notice(input);
  const onDevice = entries.filter((entry) => !alreadyShown(entry, view)).map((entry) => entryCard(entry, now, sayHolds(draft2), pageNotice === null)).reverse();
  const project = view?.project ?? null;
  const projectCards = [];
  if (project !== null && project.finished !== null)
    projectCards.push(finishedCard(project.finished));
  if (project !== null && project.agreement !== null)
    projectCards.push(agreementCard(project.agreement, now));
  const paused = view?.needsYou !== null && view?.needsYou !== void 0 && "stopId" in view.needsYou;
  const overrun = pausedForOverrun(view);
  const context = {
    delivery: project?.delivery ?? null,
    playing: project?.playing ?? null,
    pending: entries,
    paused,
    remarks: view?.remarks ?? /* @__PURE__ */ new Map(),
    pausedWhy: overrun ? WORDS.pausedGoAhead : WORDS.pausedGoAheadOther
  };
  const remarkCards = remarks.map((remark2) => remarkCard(remark2, answers.get(remark2.id), input.canAnswerReading, now, context));
  const drawn2 = [...onDevice, ...remarkCards, ...projectCards];
  const area = project === null ? null : playArea(project, input.play ?? { kind: "none" }, entries.some(isWaitingVersionChoice), entries.some((entry) => entry.action.kind === "play-input" && isWaiting(entry)), now);
  const shown = input.examples ? drawn2 : drawn2.map((card) => card.example ? { ...card, example: false } : card);
  const off = input.disconnected === true;
  const cards = off ? shown.map((card) => ({ ...card, body: withoutSending(card.body) })) : shown;
  const say2 = sayPart(view, draft2, input.draftKept, switchingTo(view, entries, input.play ?? { kind: "none" }));
  return {
    title: project?.name ?? WORDS.yourGame,
    needsYou: needsYouStrip(view, cards),
    play: { label: area === null ? playLabel(view) : area.heading, playable: false },
    playArea: area === null || !off ? area : { ...area, body: withoutSending(area.body), panel: withoutSending(area.panel).map(waitingMove) },
    say: off ? { ...say2, canSend: false, blocked: null } : say2,
    about: project === null ? [] : aboutLines(project, now),
    notice: pageNotice ?? input.message ?? null,
    cards
  };
}
function sends(act) {
  return act.do !== "put-back" && act.do !== "finish-say-first";
}
function withoutSending(blocks) {
  return blocks.map((block) => "row" in block ? { row: block.row.map((button) => button.act === null || !sends(button.act) ? button : { label: button.label, act: null }) } : block);
}
function waitingForAnswer(view, cards) {
  const waiting = [...view?.remarks.values() ?? []].filter((remark2) => remark2.standing === "needs-your-answer").sort(byReceivedInstant);
  const oldest = waiting.at(-1);
  if (oldest === void 0)
    return null;
  const card = cards.find((candidate) => candidate.id === oldest.id);
  return {
    text: waiting.length === 1 ? WORDS.answerWaitedFor : WORDS.answersWaitedFor.replace("{count}", String(waiting.length)),
    target: card === void 0 ? { kind: "about" } : { kind: "card", id: card.id },
    about: card?.quote ?? null
  };
}
function pausedForOverrun(view) {
  const item = view?.needsYou ?? null;
  if (item === null || !("stopId" in item))
    return false;
  const current = view?.remarks.get(item.remarkId)?.current;
  return current?.kind === "stop" && current.stop.id === item.stopId && current.stop.charge !== void 0 && current.stop.charge.overrun > 0;
}
function waitingMove(block) {
  return "row" in block ? { row: block.row.map((button) => button.label === WORDS.rerolling ? { ...button, label: WORDS.moveWaiting } : button) } : block;
}
function isWaitingVersionChoice(entry) {
  const kind = entry.action.kind;
  return (kind === "play-version" || kind === "go-back" || kind === "accept-game") && isWaiting(entry);
}
var isWaiting = (entry) => entry.state.kind === "saved" || entry.state.kind === "sending";
function playLabel(view) {
  if (view === null)
    return WORDS.notKnownYet;
  const playing = view.project.playing;
  return playing === null ? WORDS.noVersionYet : `${versionName(playing)}: ${WORDS.cannotPlayHereYet}`;
}
var capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
function sayHolds(draft2) {
  return draft2.correcting !== null ? "correction" : draft2.text.trim() !== "" ? "words" : "nothing";
}
function switchingTo(view, entries, play) {
  const pending = entries.find((entry) => (entry.action.kind === "play-version" || entry.action.kind === "go-back") && isWaiting(entry));
  if (pending !== void 0 && (pending.action.kind === "play-version" || pending.action.kind === "go-back"))
    return pending.action.version;
  return play.kind === "opening" ? view?.project.playing ?? null : null;
}
function sayPart(view, draft2, draftKept, switching) {
  const note = draftKept ? null : WORDS.draftNotKept;
  const bytes = utf8Bytes(draft2.text);
  const tooLong = bytes > WORDS_LIMIT_BYTES ? WORDS.tooLong.replace("{amount}", howMuchTooLong(bytes, WORDS_LIMIT_BYTES)) : null;
  if (draft2.correcting !== null) {
    return {
      label: `${WORDS.correctionFor} “${draft2.correcting.remarkWords}”`,
      placeholder: WORDS.correctionPlaceholder,
      correcting: true,
      canSend: tooLong === null,
      blocked: tooLong,
      note
    };
  }
  const placeholder = WORDS.sayPlaceholder;
  if (switching !== null) {
    const about = draft2.text !== "" && draft2.version !== "not-yet-known" ? draft2.version : switching;
    return { label: capital(aboutText(about)), placeholder, correcting: false, canSend: false, blocked: withVersion(WORDS.openingVersion, switching), note };
  }
  const version = draft2.text !== "" && draft2.version !== "not-yet-known" ? draft2.version : view === null ? "not-yet-known" : view.project.playing;
  if (version !== "not-yet-known") {
    return { label: capital(aboutText(version)), placeholder, correcting: false, canSend: tooLong === null, blocked: tooLong, note };
  }
  return { label: "", placeholder, correcting: false, canSend: false, blocked: tooLong, note };
}
function notice(input) {
  const { view, reach, connected } = input;
  if (input.disconnected === true)
    return WORDS.disconnected;
  if (view === null && reach.kind === "refused") {
    if (reach.failure.code === "project-unknown")
      return WORDS.notOpenHere;
    return (reach.failure.code in FAILURE_WORDS ? FAILURE_WORDS[reach.failure.code] : FAILURE_WORDS.other).happened;
  }
  if (!connected)
    return WORDS.notConnected;
  if (view === null && reach.kind === "no-answer")
    return WORDS.notReached;
  if (view === null && reach.kind === "unreadable")
    return WORDS.unreadableAnswer;
  if (view === null)
    return WORDS.loading;
  return null;
}
function alreadyShown(entry, view) {
  if (view === null)
    return false;
  if (entry.action.kind === "correct-reading")
    return view.remarks.has(entry.action.remarkId);
  if (entry.action.kind !== "send-remark") {
    const waiting2 = entry.state.kind === "saved" || entry.state.kind === "sending";
    if (!waiting2)
      return false;
    if (entry.action.kind !== "answer-forecast")
      return true;
    const forecastId = entry.action.forecastId;
    return [...view.remarks.values()].some((remark2) => remark2.current?.kind === "forecast" && remark2.current.forecast.id === forecastId);
  }
  const waiting = entry.state.kind === "saved" || entry.state.kind === "sending";
  return waiting && view.remarks.has(entry.action.actionId);
}
function needsYouStrip(view, cards) {
  const item = view?.needsYou ?? null;
  if (item === null)
    return waitingForAnswer(view, cards);
  const wanted = "stopId" in item ? item.remarkId : item.kind === "agreement" ? `agreement-${item.id}` : item.kind === "delivery" ? "finished" : item.remarkId;
  const card = wanted === null ? void 0 : cards.find((candidate) => candidate.id === wanted);
  return {
    text: "stopId" in item ? pausedForOverrun(view) ? WORDS.pausedStrip : WORDS.pausedStripOther : NEEDS_YOU_WORDS[item.kind],
    target: card === void 0 ? { kind: "about" } : { kind: "card", id: card.id },
    about: card?.quote ?? null
  };
}
function aboutLines(project, now) {
  const lines = [];
  if (project.journey !== null)
    lines.push(pageLine(`${WORDS.whereItStands} ${JOURNEY_WORDS[project.journey]}`));
  const agreement = project.agreement;
  if (agreement !== null) {
    lines.push({ text: agreement.summary.text, from: "conductor" });
    lines.push(pageLine(agreement.agreed ? `${WORDS.agreedOn} ${whenText(agreement.date, now)}` : WORDS.notAgreedYet));
  }
  lines.push(pageLine(moneyLine(project.money)));
  const shortfall = project.money.shortfall;
  if (shortfall !== void 0 && shortfall !== null && shortfall > 0)
    lines.push(pageLine(WORDS.shortfall.replace("{amount}", dollars(shortfall))));
  lines.push(pageLine(project.finished === null ? WORDS.noGameToKeepYet : `${WORDS.howToGetIt} ${withVersion(WORDS.readyToKeep, project.finished.version)}; use “${WORDS.getACopy}” on its card.`));
  return lines;
}

// tsc/pilot/page/core/view.js
function viewFromSnapshot(snapshot, previous) {
  const same = previous !== null && previous.project.id === snapshot.project.id;
  const withdrawn = new Map(same ? previous.withdrawn : []);
  if (same)
    for (const [id, held] of previous.remarks)
      withdrawn.set(id, Math.max(held.revision, withdrawn.get(id) ?? 0));
  const remarks = /* @__PURE__ */ new Map();
  for (const remark2 of snapshot.remarks) {
    withdrawn.delete(remark2.id);
    keepNewer(remarks, withdrawn, remark2);
  }
  return { project: snapshot.project, remarks, withdrawn, needsYou: snapshot.needsYou, marker: snapshot.marker };
}
function sameMarker(a, b) {
  return a.projectId === b.projectId && a.position === b.position;
}
function applyChanges(view, answer) {
  if (answer.since.projectId !== view.marker.projectId || answer.next.projectId !== view.marker.projectId) {
    return { ok: false, reason: "other-project" };
  }
  if (!sameMarker(answer.since, view.marker)) {
    return sameMarker(answer.next, view.marker) ? { ok: true, view } : { ok: false, reason: "not-from-this-marker" };
  }
  let project = view.project;
  let needsYou = view.needsYou;
  const remarks = new Map(view.remarks);
  const withdrawn = new Map(view.withdrawn);
  for (const change of answer.changes) {
    switch (change.kind) {
      case "project":
        if (change.project.id !== view.project.id)
          return { ok: false, reason: "other-project" };
        project = change.project;
        break;
      case "remark":
        keepNewer(remarks, withdrawn, change.remark);
        break;
      case "remark-withdrawn":
        remarks.delete(change.id);
        withdrawn.set(change.id, Math.max(change.revision, withdrawn.get(change.id) ?? 0));
        break;
      case "needs-you":
        needsYou = change.needsYou;
        break;
      default:
        return unknownChange(change);
    }
  }
  return { ok: true, view: { project, remarks, withdrawn, needsYou, marker: answer.next } };
}
function unknownChange(_change) {
  return { ok: false, reason: "unknown-change" };
}
function upsertRemark(view, remark2) {
  const remarks = new Map(view.remarks);
  if (!keepNewer(remarks, view.withdrawn, remark2))
    return view;
  return { ...view, remarks };
}
function keepNewer(remarks, withdrawn, remark2) {
  const gone = withdrawn.get(remark2.id);
  if (gone !== void 0 && gone >= remark2.revision)
    return false;
  const known = remarks.get(remark2.id);
  if (known !== void 0 && known.revision >= remark2.revision)
    return false;
  remarks.set(remark2.id, remark2);
  return true;
}

// tsc/pilot/page/core/sync.js
function refusedRead(failure) {
  if (failure.code === "other")
    throw new NoAnswer("a read the backend could not answer");
  return { ok: false, failure };
}
async function catchUp(backend2, projectId2, view) {
  if (view !== null) {
    const marker = view.marker;
    const answer = await backend2.changesSince({ kind: "changes-since", projectId: projectId2, marker });
    if (answer.outcome === "refused")
      return refusedRead(answer.failure);
    if (answer.outcome === "changes") {
      if (!sameMarker(answer.since, marker))
        throw new NoAnswer("the changes since this marker");
      const applied = applyChanges(view, answer);
      if (applied.ok)
        return { ok: true, view: applied.view, fresh: false };
    }
  }
  const snapshot = await backend2.snapshot({ kind: "snapshot", projectId: projectId2 });
  if (snapshot.outcome === "refused")
    return refusedRead(snapshot.failure);
  if (snapshot.project.id !== projectId2 || snapshot.marker.projectId !== projectId2)
    throw new NoAnswer("a snapshot of this project");
  return { ok: true, view: viewFromSnapshot(snapshot, view), fresh: true };
}

// tsc/pilot/page/core/session.js
var Session = class {
  backend;
  projectId;
  outbox;
  onChange;
  shown = null;
  state = { kind: "loading" };
  generation = 0;
  /** Promise: nothing is asked of the backend until catchUp or send is called; `onChange` follows every change. */
  constructor(backend2, projectId2, outbox2, onChange = () => {
  }) {
    this.backend = backend2;
    this.projectId = projectId2;
    this.outbox = outbox2;
    this.onChange = onChange;
  }
  /** The project as the backend last stated it; null while it is not open. */
  view() {
    return this.shown;
  }
  /** Whether the project is opening, unreachable, refused or open, as the last answer showed. */
  reach() {
    return this.state;
  }
  /**
   * Promise: brings the view up to date. A refusal empties the view (nothing stale stays shown) and says so;
   * no answer keeps the view; an answer that arrives after the view changed in between is dropped, and the
   * next call catches up from the newer view.
   */
  async catchUp() {
    const base = this.shown;
    const generation = this.generation;
    let caught;
    try {
      caught = await catchUp(this.backend, this.projectId, base);
    } catch (error) {
      if (this.shown === null && this.state.kind !== "refused")
        this.state = { kind: error instanceof UnreadableAnswer ? "unreadable" : "no-answer" };
      this.onChange();
      return;
    }
    if (this.shown !== base || this.generation !== generation)
      return;
    if (!caught.ok) {
      this.shown = null;
      this.state = { kind: "refused", failure: caught.failure };
      this.generation += 1;
    } else {
      if (caught.fresh)
        this.generation += 1;
      this.shown = caught.view;
      this.state = { kind: "ready" };
    }
    this.onChange();
  }
  /**
   * Promise: sends what waits in the outbox. Each receipt settles its entry; it is put into the view only when
   * no fresh snapshot was installed since the send began. Otherwise, or when an answer was stale, the page
   * catches up from its current marker.
   */
  async send() {
    const generation = this.generation;
    const delivered2 = await this.outbox.flush(this.backend);
    let refresh = false;
    for (const item of delivered2) {
      if (item.played !== null) {
        this.playing = { kind: "open", opened: item.played };
        continue;
      }
      if (item.stale)
        this.note = item.project !== null ? WORDS.staleProject : item.remark?.current?.kind === "stop" ? WORDS.staleStop : WORDS.staleForecast;
      const current = this.shown !== null && this.generation === generation;
      if (item.project !== null) {
        if (current && this.shown !== null)
          this.shown = { ...this.shown, project: item.project };
        else
          refresh = true;
      }
      if (item.remark !== null) {
        if (current && this.shown !== null)
          this.shown = upsertRemark(this.shown, item.remark);
        if (!current)
          refresh = true;
      }
      if (item.needsRefresh)
        refresh = true;
    }
    this.onChange();
    if (refresh)
      await this.catchUp();
  }
  playing = { kind: "none" };
  note = null;
  /** Where the test game's panel stands. */
  play() {
    return this.playing;
  }
  /** The one calm line after a stale answer, until he acts again; null when there is none. */
  message() {
    return this.note;
  }
  /** Promise: the calm line is gone; called when he acts again. */
  clearMessage() {
    this.note = null;
  }
  /**
   * Promise: opens the version in Play (a query that changes nothing) and keeps what the backend answers: the game, a save
   * this version cannot read, or a version it cannot open. An answer for a version no longer in Play is dropped; a
   * stale answer replaces the project; no answer leaves the panel to open again on the next call.
   */
  async openPlay() {
    const project = this.shown?.project;
    const delivery = project?.delivery;
    const row = project === void 0 ? void 0 : playingRow(project);
    if (project === void 0 || delivery === void 0 || row === void 0)
      return;
    const selectionRevision = delivery.selectionRevision;
    this.playing = { kind: "opening", selectionRevision };
    this.onChange();
    let answer;
    try {
      answer = await this.backend.openPlay({
        kind: "open-play",
        projectId: this.projectId,
        version: row.version,
        fingerprint: row.fingerprint,
        selectionRevision
      });
    } catch (error) {
      this.playing = error instanceof UnreadableAnswer ? { kind: "cannot-open", selectionRevision } : { kind: "not-now", selectionRevision };
      this.onChange();
      return;
    }
    if (this.shown?.project.delivery?.selectionRevision !== selectionRevision)
      return;
    switch (answer.outcome) {
      case "play-opened": {
        const { outcome: _outcome, ...opened } = answer;
        const ours = opened.version.id === row.version.id && opened.version.number === row.version.number && opened.fingerprint === row.fingerprint;
        this.playing = ours ? { kind: "open", opened } : { kind: "none" };
        break;
      }
      case "save-incompatible":
        this.playing = { kind: "incompatible", answer, selectionRevision };
        break;
      case "stale":
        if (this.shown !== null && answer.project.id === this.projectId)
          this.shown = { ...this.shown, project: answer.project };
        this.note = WORDS.staleProject;
        this.playing = { kind: "none" };
        break;
      case "refused":
        this.playing = answer.failure.code === "other" ? { kind: "not-now", selectionRevision } : { kind: "cannot-open", selectionRevision };
        break;
    }
    this.onChange();
  }
};

// tsc/pilot/page/standin/stand-in-backend.js
function emptyState(projectId2, name) {
  return {
    project: {
      id: projectId2,
      name,
      journey: null,
      money: { currency: "USD", spent: 0, held: 0, left: 0, limit: null, roundAllowance: null },
      playing: null,
      agreement: null,
      finished: null
    },
    versions: [],
    remarks: {},
    needsYou: null,
    log: [],
    logStart: 0,
    actions: {}
  };
}
function copy(value) {
  return JSON.parse(JSON.stringify(value));
}
var StandInBackend = class {
  now;
  switches = {
    noConnection: false,
    dropNextReplyAfterSaving: false,
    refuseNext: null,
    conflictNext: false,
    freshSnapshotNext: false
  };
  /** How many snapshots were asked for; lets a test see that the page took a fresh one. */
  snapshotsTaken = 0;
  s;
  /** Promise: starts from a copy of `state`; `now` gives the time the stand-in records for each receipt. */
  constructor(state, now = () => (/* @__PURE__ */ new Date()).toISOString()) {
    this.now = now;
    this.s = copy(state);
  }
  /** Promise: a copy of everything the stand-in keeps, for saving between reloads. */
  state() {
    return copy(this.s);
  }
  /** Promise: how many remarks the stand-in holds. */
  remarkCount() {
    return Object.keys(this.s.remarks).length;
  }
  // ---------- The contract ----------
  /** The whole sample project with its current marker, or a refusal for another project; rejects only when switched off. */
  async snapshot(request) {
    this.reach("a snapshot");
    if (request.projectId !== this.s.project.id)
      return { outcome: "refused", failure: { code: "project-unknown" } };
    this.snapshotsTaken += 1;
    return copy({
      outcome: "snapshot",
      project: this.s.project,
      remarks: Object.values(this.s.remarks),
      needsYou: this.s.needsYou,
      marker: this.marker()
    });
  }
  /** Every change after the marker in order, "take a fresh snapshot" for a marker it no longer holds, or a refusal for another project. */
  async changesSince(request) {
    this.reach("what changed");
    if (this.switches.freshSnapshotNext) {
      this.switches.freshSnapshotNext = false;
      return { outcome: "take-fresh-snapshot" };
    }
    if (request.projectId !== this.s.project.id)
      return { outcome: "refused", failure: { code: "project-unknown" } };
    const position = Number(request.marker.position);
    const end = this.s.logStart + this.s.log.length;
    if (request.marker.projectId !== this.s.project.id || !Number.isInteger(position) || position < this.s.logStart || position > end) {
      return { outcome: "take-fresh-snapshot" };
    }
    return copy({ outcome: "changes", since: request.marker, changes: this.s.log.slice(position - this.s.logStart), next: this.marker() });
  }
  /** Keeps a new remark once and returns its receipt, or a named refusal; the same id again returns the stored answer, other content a conflict. */
  async sendRemark(request) {
    this.reach("a remark");
    const forced = this.forced();
    if (forced !== null)
      return forced;
    if (request.projectId !== this.s.project.id)
      return { outcome: "refused", failure: { code: "project-unknown" } };
    const content = [request.kind, request.words, request.aboutVersion?.id ?? null, request.picture];
    const before = this.replay(request.actionId, content);
    if (before === "conflict")
      return { outcome: "conflict", failure: { code: "same-id-different-content" } };
    if (before !== null)
      return this.deliver(before);
    const held = this.s.remarks[request.actionId];
    if (held !== void 0) {
      const same = held.words === request.words && (held.aboutVersion?.id ?? null) === (request.aboutVersion?.id ?? null);
      return same ? this.deliver({ outcome: "received", remark: held }) : { outcome: "conflict", failure: { code: "same-id-different-content" } };
    }
    if (request.aboutVersion !== null) {
      const id = request.aboutVersion.id;
      const known = this.s.versions.find((version) => version.id === id);
      if (known === void 0)
        return { outcome: "refused", failure: { code: "not-found" } };
      if (known.number !== request.aboutVersion.number)
        return { outcome: "refused", failure: { code: "invalid-request" } };
    }
    if (request.words.trim() === "")
      return { outcome: "refused", failure: { code: "words-empty" } };
    if (utf8Bytes(request.words) > WORDS_LIMIT_BYTES)
      return { outcome: "refused", failure: { code: "words-too-long" } };
    const remark2 = {
      id: request.actionId,
      revision: 1,
      words: request.words,
      aboutVersion: request.aboutVersion,
      standing: "received",
      reading: null,
      writtenAt: request.writtenAt,
      receivedAt: this.now(),
      current: null,
      follows: null
    };
    this.putRemark(remark2);
    return this.deliver(this.remember(request.actionId, content, { outcome: "received", remark: remark2 }));
  }
  /** The remark held under the device's id, "not found", or a refusal for another project; never changes anything. */
  async lookUpRemark(request) {
    this.reach("a look-up");
    if (request.projectId !== this.s.project.id)
      return { outcome: "refused", failure: { code: "project-unknown" } };
    const remark2 = this.s.remarks[request.actionId];
    return remark2 === void 0 ? { outcome: "not-found" } : copy({ outcome: "found", remark: remark2 });
  }
  /** Records his answer to a reading once, beside the reading; when the remark changed since he saw it, the answer is stale. */
  async correctReading(request) {
    this.reach("an answer to a reading");
    const forced = this.forced();
    if (forced !== null)
      return forced;
    if (request.projectId !== this.s.project.id)
      return { outcome: "refused", failure: { code: "project-unknown" } };
    const content = [request.remarkId, request.verdict];
    const before = this.replay(request.actionId, content);
    if (before === "conflict")
      return { outcome: "conflict", failure: { code: "same-id-different-content" } };
    if (before !== null)
      return this.deliver(before);
    const remark2 = this.s.remarks[request.remarkId];
    if (remark2 === void 0 || remark2.reading === null)
      return { outcome: "refused", failure: { code: "not-found" } };
    if (remark2.revision !== request.remarkRevision) {
      return this.deliver(this.remember(request.actionId, content, { outcome: "stale", remark: remark2 }));
    }
    const changed = { ...remark2, revision: remark2.revision + 1, reading: { ...remark2.reading, creatorSaid: request.verdict } };
    this.putRemark(changed);
    return this.deliver(this.remember(request.actionId, content, { outcome: "done", remark: changed }));
  }
  /** Task 5: records an answer against the exact forecast; stale once a newer version appeared (see goStale). */
  async answerForecast(request) {
    this.reach("an answer to a forecast");
    const forced = this.forced();
    if (forced !== null)
      return forced;
    if (request.projectId !== this.s.project.id)
      return { outcome: "refused", failure: { code: "project-unknown" } };
    const content = [request.forecastId, request.forVersion, request.answer];
    const before = this.replay(request.actionId, content);
    if (before === "conflict")
      return { outcome: "conflict", failure: { code: "same-id-different-content" } };
    if (before !== null)
      return this.deliver(before);
    const remark2 = Object.values(this.s.remarks).find((item) => item.current?.kind === "forecast" && item.current.forecast.id === request.forecastId);
    if (remark2 === void 0 || remark2.current?.kind !== "forecast")
      return { outcome: "refused", failure: { code: "not-found" } };
    const forecast = remark2.current.forecast;
    const playing = this.s.project.playing;
    if (playing !== null && playing.id !== request.forVersion.id) {
      const fresh = { ...forecast, forVersion: playing };
      return this.deliver(this.remember(request.actionId, content, { outcome: "stale", remark: remark2, freshForecast: fresh }));
    }
    const changed = {
      ...remark2,
      revision: remark2.revision + 1,
      standing: request.answer.kind === "go-ahead" ? "being-made" : "received",
      current: null
    };
    this.putRemark(changed);
    const needs = this.s.needsYou;
    if (needs !== null && !("stopId" in needs) && needs.kind === "forecast" && needs.id === request.forecastId)
      this.setNeedsYou(null);
    return this.deliver(this.remember(request.actionId, content, { outcome: "done", remark: changed }));
  }
  /** P2's version actions are not kept by this stand-in (its sample has no delivery): each is refused as not built here. */
  async playVersion(_request) {
    return this.notHere("a version choice");
  }
  /** As playVersion: not kept by this stand-in. */
  async goBack(_request) {
    return this.notHere("a version choice");
  }
  /** As playVersion: not kept by this stand-in. */
  async acceptGame(_request) {
    return this.notHere("an acceptance");
  }
  /** As playVersion: not kept by this stand-in. */
  async openPlay(_request) {
    return this.notHere("opening Play");
  }
  /** Not kept by this stand-in: its sample reads nothing. */
  async retryReading(_request) {
    return this.notHere("reading the remark again");
  }
  /** Not kept by this stand-in: its sample has no paid try to check. */
  async checkAgain(_request) {
    return this.notHere("a check");
  }
  /** Not kept by this stand-in: its sample has no paid stop. */
  async acknowledgeStop(_request) {
    return this.notHere("an acknowledgement");
  }
  /** As playVersion: not kept by this stand-in. */
  async playInput(_request) {
    return this.notHere("a move");
  }
  notHere(what) {
    this.reach(what);
    return { outcome: "refused", failure: { code: "not-available-yet" } };
  }
  // ---------- What a test (or the stand-in page) may do to it ----------
  /** A newer version appears and is put in Play, so anything pinned to the older one is stale. */
  goStale() {
    const playing = this.s.project.playing;
    const next = playing === null ? 1 : playing.number + 1;
    const version = { id: `v${next}`, number: next };
    this.s.versions.push(version);
    this.setProject({ ...this.s.project, playing: version });
  }
  /** The stand-in forgets its old changes, so every marker handed out before is too old. */
  markersGoStale() {
    this.s.logStart += this.s.log.length + 1;
    this.s.log = [];
  }
  /** The conductor's reading of a remark arrives. */
  addReading(remarkId, sentence) {
    const remark2 = this.s.remarks[remarkId];
    if (remark2 === void 0)
      return;
    this.putRemark({
      ...remark2,
      revision: remark2.revision + 1,
      reading: { sentence: { by: "conductor", text: sentence }, creatorSaid: { kind: "not-yet" } }
    });
  }
  /** The backend states the single thing that needs him, or that nothing does. */
  setNeedsYou(needsYou) {
    this.s.needsYou = needsYou;
    this.s.log.push({ kind: "needs-you", needsYou });
  }
  /** A remark is withdrawn; the withdrawal carries its final, higher revision. */
  withdraw(remarkId) {
    const remark2 = this.s.remarks[remarkId];
    if (remark2 === void 0)
      return;
    delete this.s.remarks[remarkId];
    this.s.log.push({ kind: "remark-withdrawn", id: remarkId, revision: remark2.revision + 1 });
  }
  // ---------- Inside ----------
  reach(what) {
    if (this.switches.noConnection)
      throw new NoAnswer(what);
  }
  forced() {
    if (this.switches.refuseNext !== null) {
      const code = this.switches.refuseNext;
      this.switches.refuseNext = null;
      return { outcome: "refused", failure: { code } };
    }
    if (this.switches.conflictNext) {
      this.switches.conflictNext = false;
      return { outcome: "conflict", failure: { code: "same-id-different-content" } };
    }
    return null;
  }
  /** The stored answer for this id, 'conflict' when the id was used with other content, or null when the id is new. */
  replay(actionId, content) {
    const stored = this.s.actions[actionId];
    if (stored === void 0)
      return null;
    return stored.content === JSON.stringify(content) ? copy(stored.answer) : "conflict";
  }
  remember(actionId, content, answer) {
    this.s.actions[actionId] = { content: JSON.stringify(content), answer: copy(answer) };
    return answer;
  }
  /** Hands an answer back, unless the switch says the answer is lost after saving. */
  deliver(answer) {
    if (this.switches.dropNextReplyAfterSaving) {
      this.switches.dropNextReplyAfterSaving = false;
      throw new NoAnswer("the answer, which was lost after saving");
    }
    return copy(answer);
  }
  putRemark(remark2) {
    this.s.remarks[remark2.id] = remark2;
    this.s.log.push({ kind: "remark", remark: remark2 });
  }
  setProject(project) {
    this.s.project = project;
    this.s.log.push({ kind: "project", project });
  }
  marker() {
    return { projectId: this.s.project.id, position: String(this.s.logStart + this.s.log.length) };
  }
};

// tsc/pilot/page/standin/sample-project.js
var say = (text) => ({ by: "conductor", text });
var v = (number) => ({ id: `v${number}`, number });
var ago = (minutes) => new Date(Date.now() - minutes * 6e4).toISOString();
function remark(id, words, minutesAgo, extra) {
  const at = ago(minutesAgo);
  return {
    id,
    revision: 1,
    words,
    aboutVersion: v(11),
    standing: "received",
    reading: null,
    writtenAt: at,
    receivedAt: at,
    current: null,
    follows: null,
    ...extra
  };
}
var checks = [
  { what: say("A whole fight finishes"), by: "program", result: "fine", internalName: "battle-sim-worker:finish" },
  { what: say("Cards fit on a phone screen"), by: "reader", result: "failed", internalName: "layout-model-review" },
  { what: say("Someone new can learn the rules"), by: "person", result: "not-checked", internalName: "newcomer-stage-gate" },
  { what: say("The game opens without errors"), by: "program", result: "nothing-recorded", internalName: "boot-check.json" }
];
function sampleState() {
  const state = emptyState("sample", "Night Market Cards");
  state.versions = [v(9), v(10), v(11), v(12)];
  state.project = {
    ...state.project,
    journey: "private-game",
    money: { currency: "USD", spent: 1240, held: 300, left: 3460, limit: 5e3, roundAllowance: 500 },
    playing: v(11),
    agreement: {
      id: "a1",
      summary: say("A two-player card duel at a night market: each round lasts a minute, and the best hand of three rounds wins."),
      fullText: "A two-player card duel set at a night market. Each player has a deck of 20 cards. A round lasts about a minute; three rounds make a match. Rerolling a hand costs one coin. Forty pictures, one for each card.",
      date: ago(6 * 24 * 60),
      playedBeforeReading: v(9),
      agreed: false
    },
    finished: {
      version: v(12),
      triedBy: [{ who: "you", result: "yes" }, { who: "newcomer-program", result: "yes" }, { who: "new-person", result: "not-known" }],
      testedSha256: "c0ffee".padEnd(64, "0"),
      accepted: false
    }
  };
  const remarks = [
    remark("r-receipt", "the reroll button is hard to find", 2, {}),
    remark("r-reading", "the fights are boring, takes so long", 10, {
      revision: 2,
      reading: { sentence: say("the fights last too long and look alike."), creatorSaid: { kind: "not-yet" } }
    }),
    remark("r-corrected", "the colours are too dark", 30, {
      revision: 3,
      reading: { sentence: say("the whole board should be brighter."), creatorSaid: { kind: "not-what-i-meant", words: "only the card backs, the board is fine" } }
    }),
    remark("r-forecast", "make reroll cost one coin", 60, {
      standing: "needs-your-yes",
      reading: { sentence: say("a reroll should cost one coin instead of two."), creatorSaid: { kind: "right" } },
      current: { kind: "forecast", forecast: {
        id: "f1",
        forVersion: v(11),
        path: "one-value",
        changes: [say("the price of a reroll")],
        stays: [say("all 40 pictures"), say("the rules")],
        reopens: [],
        valueChange: { what: say("Price of a reroll"), oldValue: "2 coins", newValue: "1 coin" },
        checksTouched: [checks[0]],
        picturesToMake: 0,
        cost: { known: true, low: 300, high: 500 },
        time: { known: true, low: 60, high: 60 },
        allowanceLeft: 500,
        yesNeeded: { needed: true, why: say("This changes a rule you agreed to.") },
        canRecordGoAhead: true
      } }
    }),
    remark("r-choice", "the characters all attack the same way", 90, {
      standing: "needs-your-yes",
      current: { kind: "choice", choice: {
        id: "c1",
        question: say("Which of these looks right?"),
        alternatives: [
          { id: "A", label: "A", still: { path: "samples/a.png", sha256: "1".repeat(64) }, moving: null },
          { id: "B", label: "B", still: { path: "samples/b.png", sha256: "2".repeat(64) }, moving: null },
          { id: "C", label: "C", still: { path: "samples/c.png", sha256: "3".repeat(64) }, moving: null }
        ],
        sameScene: say("The same fight in each.")
      } }
    }),
    remark("r-version", "fights should be shorter", 180, {
      standing: "ready-to-try",
      current: { kind: "version", version: {
        ref: v(12),
        madeAt: ago(120),
        state: "safe-to-show",
        changed: [say("fights are about half as long"), say("each group attacks in its own way"), say("the timer is shown on top"), say("the last card glows")],
        faults: [say("on a phone the board is cramped")],
        notChecked: [say("a whole fight at full speed")],
        checks,
        cost: 210,
        before: v(11),
        canRestore: true,
        files: [{ path: "game/index.html", sha256: "4".repeat(64) }]
      } }
    }),
    remark("r-closing", "the timer is too fast", 240, {
      standing: "waiting-for-your-play",
      current: { kind: "closing-question", closing: { tryVersion: v(12) } }
    }),
    remark("r-question", "losing should hurt more", 300, {
      standing: "needs-your-yes",
      current: { kind: "question", question: {
        id: "q1",
        question: say("Should losing a fight cost more as the match goes on?"),
        answers: [
          { id: "yes", label: say("Yes"), leadsTo: say("matches end sooner") },
          { id: "no", label: say("No"), leadsTo: say("matches can run long") }
        ],
        youDecide: { allowed: true, defaultAnswerId: "no" }
      } }
    }),
    remark("r-stop", "add a whole new market district", 400, {
      standing: "stopped",
      current: { kind: "stop", stop: {
        id: "s1",
        happened: say("We have reached the limit you set for trying this idea ($20)."),
        kept: say("Everything made so far is kept."),
        options: [
          { kind: "stop-here", leadsTo: say("the idea is set aside; nothing more is spent") },
          { kind: "smaller-version", leadsTo: say("one new stall instead of a district, about $4") },
          { kind: "add-money", amount: 1e3, leadsTo: say("work on the district goes on") }
        ]
      } }
    })
  ];
  for (const item of remarks)
    state.remarks[item.id] = item;
  state.needsYou = { kind: "forecast", id: "f1", remarkId: "r-forecast" };
  return state;
}

// tsc/pilot/page/core/check.js
var isFields = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isText = (value) => typeof value === "string";
var isCount = (value, least) => Number.isInteger(value) && value >= least;
var orNull = (value, check) => value === null || check(value);
var oneOf = (value, allowed) => typeof value === "string" && allowed.includes(value);
var STANDINGS = ["received", "needs-your-yes", "being-made", "ready-to-try", "waiting-for-your-play", "answered", "confirmed", "still-not-right", "stopped", "needs-your-answer", "being-read", "no-change-needed", "question-answered", "unsupported"];
var JOURNEY = ["idea", "private-game", "finished-piece", "whole-game", "release-candidate", "accepted-delivery", "later-change"];
var NEEDS_KINDS = ["forecast", "choice", "question", "limit", "agreement", "delivery"];
function isVersionRef(value) {
  return isFields(value) && isText(value.id) && isCount(value.number, 1);
}
function isMarker(value) {
  return isFields(value) && isText(value.projectId) && isText(value.position);
}
function isFailure(value) {
  return isFields(value) && isText(value.code);
}
function isMoney(value) {
  if (!isFields(value) || value.currency !== "USD")
    return false;
  return ["spent", "held", "left", "limit", "roundAllowance"].every((key) => orNull(value[key], (amount2) => isCount(amount2, 0))) && (!("shortfall" in value) || orNull(value.shortfall, (amount2) => isCount(amount2, 1))) && (!("unshowable" in value) || value.unshowable === true && value.spent === null && value.left === null);
}
var isSha256 = (value) => isText(value) && /^[0-9a-f]{64}$/.test(value);
var isFile = (value) => isFields(value) && isText(value.path) && isSha256(value.sha256);
function isSave(value) {
  if (!isFields(value))
    return false;
  switch (value.status) {
    case "none":
      return isCount(value.revision, 0);
    case "resumable":
      return isCount(value.format, 1) && isCount(value.revision, 0);
    case "incompatible":
      return isCount(value.format, 1) && isCount(value.supportedFormat, 1);
    default:
      return false;
  }
}
function isMeasurement(value) {
  if (!isFields(value) || typeof value.passed !== "boolean" || !isFields(value.observation))
    return false;
  const seen = value.observation;
  return isCount(seen.displayedPrice, 0) && Array.isArray(seen.balances) && seen.balances.every((n) => isCount(n, 0)) && Array.isArray(seen.accepted) && seen.accepted.every((b) => typeof b === "boolean");
}
function isDeliveryVersion(value) {
  return isFields(value) && isVersionRef(value.version) && isSha256(value.fingerprint) && orNull(value.before, isVersionRef) && oneOf(value.availability, ["available", "unavailable"]) && Array.isArray(value.files) && value.files.every(isFile) && orNull(value.measurement, isMeasurement) && isSave(value.save) && (!("acceptanceBlock" in value) || orNull(value.acceptanceBlock, isText));
}
function isAcceptance(value) {
  if (!isFields(value))
    return false;
  if (value.status === "undecided")
    return true;
  return value.status === "accepted" && isVersionRef(value.version) && isSha256(value.fingerprint) && isText(value.acceptedAt) && (!("earlier" in value) || Array.isArray(value.earlier) && value.earlier.every((item) => isFields(item) && isVersionRef(item.version) && isText(item.acceptedAt)));
}
function isActiveAttempt(value) {
  return isFields(value) && isText(value.attemptId) && isText(value.remarkId) && oneOf(value.state, ["working", "waiting-for-version", "waiting-for-charge"]) && isVersionRef(value.version);
}
function isDelivery(value) {
  return isFields(value) && isCount(value.revision, 0) && isCount(value.selectionRevision, 0) && orNull(value.activeAttempt, isActiveAttempt) && Array.isArray(value.versions) && value.versions.every(isDeliveryVersion) && isAcceptance(value.acceptance);
}
function isProject(value) {
  return isFields(value) && isText(value.id) && isText(value.name) && orNull(value.journey, (point) => oneOf(point, JOURNEY)) && isMoney(value.money) && orNull(value.playing, isVersionRef) && value.agreement === null && value.finished === null && (!("delivery" in value) || isDelivery(value.delivery));
}
function isForecastChoice(value) {
  return isFields(value) && (value.kind === "go-ahead" || value.kind === "not-now" || value.kind === "change-it" && isText(value.words));
}
function isReading(value) {
  if (!isFields(value) || !isFields(value.sentence) || value.sentence.by !== "conductor" || !isText(value.sentence.text))
    return false;
  const said = value.creatorSaid;
  if (!isFields(said))
    return false;
  return said.kind === "not-yet" || said.kind === "right" || said.kind === "not-what-i-meant" && isText(said.words);
}
var isSentence = (value) => isFields(value) && value.by === "conductor" && isText(value.text);
var isSentences = (value) => Array.isArray(value) && value.every(isSentence);
function isEstimate(value) {
  if (!isFields(value))
    return false;
  if (value.known === false)
    return true;
  return value.known === true && isCount(value.low, 0) && isCount(value.high, 0) && value.low <= value.high;
}
function isCheck(value) {
  return isFields(value) && isSentence(value.what) && oneOf(value.by, ["program", "reader", "person"]) && oneOf(value.result, ["fine", "failed", "not-checked", "nothing-recorded"]) && isText(value.internalName);
}
function isForecast(value) {
  if (!isFields(value))
    return false;
  const change = value.valueChange;
  const yes = value.yesNeeded;
  return isText(value.id) && isVersionRef(value.forVersion) && oneOf(value.path, ["one-value", "remake-a-part", "new-idea"]) && isSentences(value.changes) && isSentences(value.stays) && isSentences(value.reopens) && (change === null || isFields(change) && isSentence(change.what) && isText(change.oldValue) && isText(change.newValue)) && Array.isArray(value.checksTouched) && value.checksTouched.every(isCheck) && isCount(value.picturesToMake, 0) && isEstimate(value.cost) && isEstimate(value.time) && orNull(value.allowanceLeft, (left) => isCount(left, 0)) && isFields(yes) && (yes.needed === false || yes.needed === true && isSentence(yes.why)) && typeof value.canRecordGoAhead === "boolean" && (!("fromWords" in value) || isText(value.fromWords)) && (!("askedAgain" in value) || isSentence(value.askedAgain));
}
function isStop(value) {
  if (!isFields(value) || !isText(value.id) || !isSentence(value.happened) || !isSentence(value.kept) || !Array.isArray(value.options))
    return false;
  const optionsOk = value.options.every((option) => isFields(option) && (option.kind === "acknowledge" && isSentence(option.text) || (option.kind === "retry-reading" || option.kind === "check-again") && isSentence(option.text) && Object.keys(option).length === 2 || option.kind === "retry" && isForecast(option.forecast) || isSentence(option.leadsTo) && (option.kind === "stop-here" || option.kind === "smaller-version" || option.kind === "add-money" && isCount(option.amount, 1)) || isText(option.kind) && !KNOWN_STOP_OPTIONS.includes(option.kind)));
  return optionsOk && (!("charge" in value) || isCharge(value.charge));
}
function isCharge(value) {
  return isFields(value) && isCount(value.authorized, 0) && isCount(value.actual, 0) && isCount(value.overrun, 0) && value.overrun === Math.max(0, value.actual - value.authorized);
}
function isVersion2(value) {
  return isFields(value) && isVersionRef(value.ref) && isText(value.madeAt) && oneOf(value.state, ["safe-to-show", "dependable", "accepted"]) && isSentences(value.changed) && isSentences(value.faults) && isSentences(value.notChecked) && Array.isArray(value.checks) && value.checks.every(isCheck) && orNull(value.cost, (cost) => isCount(cost, 0)) && orNull(value.before, isVersionRef) && typeof value.canRestore === "boolean" && Array.isArray(value.files) && value.files.every((file) => isFields(file) && isText(file.path) && isText(file.sha256) && /^[0-9a-f]{64}$/.test(file.sha256));
}
function isStep(value) {
  if (!isFields(value))
    return false;
  if (value.kind === "forecast") {
    const stageOk = !("attemptStage" in value) || oneOf(value.attemptStage, ["working", "waiting-for-version"]);
    return stageOk && isForecast(value.forecast);
  }
  if (value.kind === "stop")
    return isStop(value.stop);
  if (value.kind === "version")
    return isVersion2(value.version);
  if (value.kind === "clarification")
    return isSentence(value.question);
  if (value.kind === "no-change" || value.kind === "unsupported")
    return isSentence(value.message);
  return false;
}
function isCharges(value) {
  if (!isFields(value) || value.currency !== "USD" || !Array.isArray(value.attempts) || value.attempts.length === 0)
    return false;
  const tries = value.attempts;
  if (!tries.every(isTryCharge))
    return false;
  if ("unshowable" in value)
    return value.unshowable === true && value.total === null;
  return isCount(value.total, 0) && tries.reduce((sum, item) => sum + item.charged, 0) === value.total;
}
function isTryCharge(value) {
  if (!isFields(value) || !isText(value.id) || !isCount(value.charged, 0))
    return false;
  if ("authorized" in value && !isCount(value.authorized, 0))
    return false;
  const adjusted = "adjustments" in value;
  if (adjusted !== "adjustmentNotice" in value)
    return false;
  return !adjusted || Array.isArray(value.adjustments) && value.adjustments.length > 0 && value.adjustments.every((item) => isFields(item) && isCount(item.before, 0) && isCount(item.after, 0)) && isSentence(value.adjustmentNotice);
}
function isRemark(value) {
  return isFields(value) && isText(value.id) && isCount(value.revision, 1) && isText(value.words) && orNull(value.aboutVersion, isVersionRef) && oneOf(value.standing, STANDINGS) && orNull(value.reading, isReading) && (!("waitingForAttempt" in value) || orNull(value.waitingForAttempt, (wait) => isFields(wait) && isText(wait.remarkId) && isText(wait.attemptId))) && isText(value.writtenAt) && isText(value.receivedAt) && orNull(value.current, isStep) && orNull(value.follows, isText) && (!("charges" in value) || isCharges(value.charges)) && (!("forecastDecision" in value) || isDecision(value.forecastDecision)) && (!("changes" in value) || Array.isArray(value.changes) && value.changes.every((change) => isFields(change) && isText(change.actionId) && isText(change.words) && isText(change.at))) && (!("earlierForecastDecisions" in value) || Array.isArray(value.earlierForecastDecisions) && value.earlierForecastDecisions.every(isDecision));
}
function isDecision(value) {
  return isFields(value) && isText(value.forecastId) && isText(value.actionId) && isForecastChoice(value.answer);
}
function isNeedsYou(value) {
  if (value === null)
    return true;
  if (!isFields(value))
    return false;
  if ("stopId" in value)
    return Object.keys(value).length === 2 && isText(value.remarkId) && isText(value.stopId);
  return oneOf(value.kind, NEEDS_KINDS) && isText(value.id) && orNull(value.remarkId, isText);
}
function isChange(value) {
  if (!isFields(value))
    return false;
  switch (value.kind) {
    case "project":
      return isProject(value.project);
    case "remark":
      return isRemark(value.remark);
    case "remark-withdrawn":
      return isText(value.id) && isCount(value.revision, 1);
    case "needs-you":
      return isNeedsYou(value.needsYou);
    default:
      return false;
  }
}
function failureOutcome(value, outcomes) {
  return oneOf(value.outcome, outcomes) && isFailure(value.failure);
}
function checkSnapshotAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["refused"]))
    return value;
  const ok = value.outcome === "snapshot" && isProject(value.project) && Array.isArray(value.remarks) && value.remarks.every(isRemark) && isNeedsYou(value.needsYou) && isMarker(value.marker);
  return ok ? value : null;
}
function checkChangesAnswer(value) {
  if (!isFields(value))
    return null;
  if (value.outcome === "take-fresh-snapshot" || failureOutcome(value, ["refused"]))
    return value;
  const ok = value.outcome === "changes" && isMarker(value.since) && isMarker(value.next) && Array.isArray(value.changes) && value.changes.every(isChange);
  return ok ? value : null;
}
function checkSendRemarkAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  return value.outcome === "received" && isRemark(value.remark) ? value : null;
}
function checkLookUpRemarkAnswer(value) {
  if (!isFields(value))
    return null;
  if (value.outcome === "not-found" || failureOutcome(value, ["refused"]))
    return value;
  return value.outcome === "found" && isRemark(value.remark) ? value : null;
}
function checkCorrectReadingAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  return oneOf(value.outcome, ["done", "stale"]) && isRemark(value.remark) ? value : null;
}
function checkAnswerForecastAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  if (value.outcome === "done")
    return isRemark(value.remark) ? value : null;
  return value.outcome === "stale" && isRemark(value.remark) && orNull(value.freshForecast, isForecast) ? value : null;
}
function checkDeliveryAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  return oneOf(value.outcome, ["done", "stale"]) && isProject(value.project) ? value : null;
}
function isPlayView(value) {
  if (!isFields(value))
    return false;
  if (value.kind === "shop")
    return isCount(value.coins, 0) && isCount(value.rerollPriceCoins, 0) && typeof value.canReroll === "boolean";
  if (value.kind === "cards")
    return isText(value.behavior) && isCount(value.round, 0) && isCount(value.score, 0);
  return false;
}
function isPlayOpened(value) {
  return isVersionRef(value.version) && isSha256(value.fingerprint) && isCount(value.selectionRevision, 0) && isSave(value.save) && isPlayView(value.view);
}
function checkOpenPlayAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["refused"]))
    return value;
  if (value.outcome === "stale")
    return isProject(value.project) ? value : null;
  if (value.outcome === "save-incompatible") {
    return isVersionRef(value.version) && isSha256(value.fingerprint) && isFields(value.save) && value.save.status === "incompatible" && isSave(value.save) ? value : null;
  }
  return value.outcome === "play-opened" && isPlayOpened(value) ? value : null;
}
function checkPlayInputAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  if (value.outcome === "stale")
    return isProject(value.project) ? value : null;
  return value.outcome === "played" && isPlayOpened(value) ? value : null;
}
function checkAcknowledgeStopAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  if (value.outcome === "done")
    return isRemark(value.remark) ? value : null;
  return value.outcome === "stale" && isRemark(value.remark) && value.freshForecast === null ? value : null;
}
function checkRetryReadingAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  if (value.outcome === "done")
    return isRemark(value.remark) ? value : null;
  return value.outcome === "stale" && isRemark(value.remark) && orNull(value.freshForecast, isForecast) ? value : null;
}
function checkCheckAgainAnswer(value) {
  if (!isFields(value))
    return null;
  if (failureOutcome(value, ["conflict", "refused"]))
    return value;
  if (value.outcome === "done")
    return isRemark(value.remark) ? value : null;
  return value.outcome === "stale" && isRemark(value.remark) && (!("freshForecast" in value) || orNull(value.freshForecast, isForecast)) ? value : null;
}

// tsc/pilot/page/app/http-backend.js
var SESSION_HEADER = "X-Unfold-Pilot-Session";
var HttpBackend = class {
  origin;
  secret;
  send;
  /**
   * Promise: talks to `origin` ('' for this page's own) with the secret `secret` holds, through `send`, which is the
   * browser's fetch unless a test gives another.
   */
  constructor(origin, secret2, send2 = (url, init) => fetch(url, init)) {
    this.origin = origin;
    this.secret = secret2;
    this.send = send2;
  }
  /** The snapshot in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async snapshot(request) {
    return this.ask(request.projectId, "query", request, checkSnapshotAnswer, "a snapshot");
  }
  /** The changes since the page's marker in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async changesSince(request) {
    return this.ask(request.projectId, "query", request, checkChangesAnswer, "what changed");
  }
  /** The look-up's answer in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async lookUpRemark(request) {
    return this.ask(request.projectId, "query", request, checkLookUpRemarkAnswer, "a look-up");
  }
  /** The remark's receipt or named failure in the agreed shape, or a rejection with NoAnswer, leaving the send uncertain. */
  async sendRemark(request) {
    return this.ask(request.projectId, "actions", request, checkSendRemarkAnswer, "a remark");
  }
  /** The answer to a reading in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async correctReading(request) {
    return this.ask(request.projectId, "actions", request, checkCorrectReadingAnswer, "an answer to a reading");
  }
  /** The answer to his answer to a forecast in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async answerForecast(request) {
    return this.ask(request.projectId, "actions", request, checkAnswerForecastAnswer, "an answer to a forecast");
  }
  /** The project after Play in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async playVersion(request) {
    return this.ask(request.projectId, "actions", request, checkDeliveryAnswer, "a version choice");
  }
  /** The project after Go back in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async goBack(request) {
    return this.ask(request.projectId, "actions", request, checkDeliveryAnswer, "a version choice");
  }
  /** The project after Accept in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async acceptGame(request) {
    return this.ask(request.projectId, "actions", request, checkDeliveryAnswer, "an acceptance");
  }
  /** The opened game in the agreed shape (a query, at the query door), or a rejection with NoAnswer when none usable came back. */
  async openPlay(request) {
    return this.ask(request.projectId, "query", request, checkOpenPlayAnswer, "opening Play");
  }
  /** The remark as a new reading left it, or a rejection with NoAnswer when none usable came back. */
  async retryReading(request) {
    return this.ask(request.projectId, "actions", request, checkRetryReadingAnswer, "reading the remark again");
  }
  /** The remark after asking the paid service once more, or a rejection with NoAnswer when none usable came back. */
  async checkAgain(request) {
    return this.ask(request.projectId, "actions", request, checkCheckAgainAnswer, "a check");
  }
  /** The remark after his acknowledgement of a stop, or a rejection with NoAnswer when none usable came back. */
  async acknowledgeStop(request) {
    return this.ask(request.projectId, "actions", request, checkAcknowledgeStopAnswer, "an acknowledgement");
  }
  /** The game after a move in the agreed shape, or a rejection with NoAnswer when none usable came back. */
  async playInput(request) {
    return this.ask(request.projectId, "actions", request, checkPlayInputAnswer, "a move");
  }
  async ask(projectId2, door, body, check, what) {
    const secret2 = this.secret.read();
    if (secret2 === null)
      throw new Disconnected(what);
    const url = `${this.origin}/pilot/api/projects/${encodeURIComponent(projectId2)}/${door}`;
    let response;
    try {
      response = await this.send(url, {
        method: "POST",
        headers: { "content-type": "application/json", [SESSION_HEADER]: secret2 },
        credentials: "same-origin",
        redirect: "error",
        body: JSON.stringify(body)
      });
    } catch {
      throw new NoAnswer(what);
    }
    if (response.status === 401) {
      this.secret.forget();
      throw new Disconnected(what);
    }
    if (response.status === 403)
      throw new UnreadableAnswer(what);
    let value;
    try {
      value = await response.json();
    } catch {
      throw new NoAnswer(what);
    }
    if (typeof value === "object" && value !== null && value.uncertain === true)
      throw new NoAnswer(what);
    const answer = check(value);
    if (answer === null)
      throw new UnreadableAnswer(what);
    return answer;
  }
};

// tsc/pilot/page/app/session-secret.js
var SESSION_KEY = "unfold.pilot.session.v1";
var WELL_FORMED = /^[0-9a-f]{64}$/;
function tabSessionSecret() {
  return {
    read: () => {
      try {
        const value = sessionStorage.getItem(SESSION_KEY);
        return value !== null && WELL_FORMED.test(value) ? value : null;
      } catch {
        return null;
      }
    },
    forget: () => {
      try {
        sessionStorage.removeItem(SESSION_KEY);
      } catch {
      }
    }
  };
}

// tsc/pilot/page/app/render.js
function el(tag, className, text = "") {
  const node = document.createElement(tag);
  if (className !== "")
    node.className = className;
  if (text !== "")
    node.textContent = text;
  return node;
}
function lineElement(line) {
  return el("p", `line from-${line.from}`, line.text);
}
var openFolds = /* @__PURE__ */ new Set();
function foldElement(key, summary, className, lines) {
  const fold = el("details", className);
  fold.open = openFolds.has(key);
  fold.addEventListener("toggle", () => {
    if (fold.open)
      openFolds.add(key);
    else
      openFolds.delete(key);
  });
  fold.append(el("summary", "", summary), ...lines.map(lineElement));
  return fold;
}
function rowElement(buttons, firstRow, onAct2) {
  const holder = el("div", "row-holder");
  const row = el("div", "buttons");
  const reasons = [];
  buttons.forEach((button, index) => {
    const act = button.act;
    const press = el("button", firstRow && index === 0 && act !== null ? "main" : "", button.label);
    press.type = "button";
    if (act === null) {
      press.disabled = true;
      if (button.reason !== void 0)
        reasons.push(el("p", "reason", button.reason));
    } else if (act.do === "answer-question") {
      holder.append(answerBox(act, onAct2));
      return;
    } else if (act.do === "forecast" && act.answer.kind === "open-change-it") {
      press.addEventListener("click", () => toggleChangeBox(holder, act, onAct2, true));
      if (changeDrafts !== null && changeDrafts.read(act.forecastId) !== "")
        queueMicrotask(() => toggleChangeBox(holder, act, onAct2, false));
    } else {
      press.addEventListener("click", () => onAct2(act));
    }
    row.append(press);
  });
  holder.append(row, ...reasons);
  return holder;
}
var changeDrafts = null;
function keepChangeWordsIn(drafts) {
  changeDrafts = drafts;
}
function toggleChangeBox(holder, act, onAct2, focus) {
  const open = holder.querySelector(".change-box");
  if (open !== null) {
    if (focus)
      open.remove();
    return;
  }
  const box = el("div", "change-box");
  const words = el("textarea", "");
  words.rows = 2;
  words.placeholder = WORDS.changeItPlaceholder;
  words.setAttribute("aria-label", WORDS.changeItPlaceholder);
  words.value = changeDrafts?.read(act.forecastId) ?? "";
  words.addEventListener("input", () => changeDrafts?.write(act.forecastId, words.value));
  const send2 = el("button", "main", WORDS.sendChange);
  send2.type = "button";
  send2.addEventListener("click", () => {
    if (words.value.trim() === "")
      return;
    onAct2({ ...act, answer: { kind: "change-it", words: words.value } });
  });
  box.append(words, send2);
  holder.append(box);
  if (focus)
    words.focus();
}
function answerBox(act, onAct2) {
  const key = `answer:${act.remarkId}`;
  const box = el("div", "change-box");
  const words = el("textarea", "");
  words.rows = 2;
  words.placeholder = WORDS.answerPlaceholder;
  words.setAttribute("aria-label", WORDS.answerPlaceholder);
  words.value = changeDrafts?.read(key) ?? "";
  words.addEventListener("input", () => changeDrafts?.write(key, words.value));
  const send2 = el("button", "main", WORDS.answerButton);
  send2.type = "button";
  send2.addEventListener("click", () => {
    if (words.value.trim() === "" || send2.disabled)
      return;
    send2.disabled = true;
    onAct2({ do: "answer", remarkId: act.remarkId, aboutVersion: act.aboutVersion, words: words.value });
  });
  box.append(words, send2);
  return box;
}
function cardElement(card, needsYou, onAct2) {
  const node = el("article", `card${needsYou ? " needs-you" : ""}${card.example ? " example" : ""}`);
  const head = el("header", "card-head");
  head.append(el("h3", "card-heading", card.heading));
  if (card.when !== "")
    head.append(el("span", "when", card.when));
  node.append(head);
  if (card.example)
    node.append(el("p", "tag", WORDS.example));
  if (card.quote !== null)
    node.append(el("blockquote", "quote", card.quote));
  let first = true;
  node.append(...card.body.map((block) => {
    if (!("row" in block))
      return lineElement(block);
    const row = rowElement(block.row, first, onAct2);
    first = false;
    return row;
  }));
  if (card.more.length > 0)
    node.append(foldElement(`${card.id} more`, WORDS.more, "more", card.more));
  if (card.details.length > 0)
    node.append(foldElement(`${card.id} details`, WORDS.details, "details", card.details));
  return node;
}
var drawnPlay = "";
function blocksElements(blocks, onAct2, firstIsMain = true) {
  let first = firstIsMain;
  return blocks.map((block) => {
    if (!("row" in block))
      return lineElement(block);
    const row = rowElement(block.row, first, onAct2);
    first = false;
    return row;
  });
}
var drawn = /* @__PURE__ */ new Map();
var drawnAbout = "";
var empty = el("p", "empty", WORDS.nothingYet);
function arrange(parent, nodes) {
  nodes.forEach((node, index) => {
    const here = parent.children[index];
    if (here !== node)
      parent.insertBefore(node, here ?? null);
  });
  while (parent.children.length > nodes.length)
    parent.lastElementChild?.remove();
}
function drawCards(places2, screen, onAct2) {
  const byId = /* @__PURE__ */ new Map();
  const target = screen.needsYou?.target;
  for (const card of screen.cards) {
    const needsYou = target?.kind === "card" && target.id === card.id;
    const signature = JSON.stringify([card, needsYou]);
    const before = drawn.get(card.id);
    const node = before !== void 0 && before.signature === signature ? before.node : cardElement(card, needsYou, onAct2);
    drawn.set(card.id, { signature, node });
    byId.set(card.id, node);
  }
  for (const id of [...drawn.keys()])
    if (!byId.has(id))
      drawn.delete(id);
  arrange(places2.cards, byId.size > 0 ? [...byId.values()] : [empty]);
  return byId;
}
function openAbout(places2) {
  places2.about.hidden = false;
  places2.title.setAttribute("aria-expanded", "true");
  places2.about.scrollIntoView({ behavior: "smooth", block: "start" });
}
function render(places2, screen, onAct2) {
  places2.title.textContent = screen.title;
  document.title = screen.title;
  const about = JSON.stringify(screen.about);
  if (about !== drawnAbout) {
    places2.aboutLines.replaceChildren(...screen.about.map(lineElement));
    drawnAbout = about;
  }
  places2.notice.hidden = screen.notice === null;
  places2.notice.textContent = screen.notice ?? "";
  places2.playLabel.textContent = screen.play.label;
  const area = screen.playArea;
  const drawnArea = JSON.stringify(area);
  if (drawnArea !== drawnPlay) {
    drawnPlay = drawnArea;
    places2.playControls.replaceChildren(...blocksElements(area?.body ?? [], onAct2, false));
    places2.playMore.hidden = (area?.more.length ?? 0) === 0;
    places2.playMoreLines.replaceChildren(...(area?.more ?? []).map(lineElement));
    places2.playPanel.hidden = area === null;
    places2.playPanel.replaceChildren(...blocksElements(area?.panel ?? [], onAct2));
  }
  places2.playFrame.hidden = !screen.play.playable;
  places2.layout.classList.toggle("play-collapsed", !screen.play.playable);
  places2.sayLabel.textContent = screen.say.label;
  places2.sayLabel.hidden = screen.say.label === "";
  places2.saySend.setAttribute("aria-describedby", !screen.say.canSend && screen.say.blocked === null ? "notice" : "say-why");
  places2.sayBox.placeholder = screen.say.placeholder;
  places2.sayCancel.hidden = !screen.say.correcting;
  places2.saySend.disabled = !screen.say.canSend;
  places2.sayWhy.textContent = screen.say.canSend ? "" : screen.say.blocked ?? "";
  places2.sayWhy.hidden = screen.say.canSend || screen.say.blocked === null;
  places2.sayNote.textContent = screen.say.note ?? "";
  places2.sayNote.hidden = screen.say.note === null;
  const byId = drawCards(places2, screen, onAct2);
  const strip = screen.needsYou;
  places2.strip.hidden = strip === null;
  places2.stripText.textContent = strip?.text ?? "";
  const quote = strip?.about ?? null;
  places2.stripAbout.textContent = quote === null ? "" : `“${quote}”`;
  places2.stripAbout.hidden = quote === null;
  const target = strip?.target ?? null;
  const card = target?.kind === "card" ? byId.get(target.id) : void 0;
  places2.strip.onclick = target === null ? null : card !== void 0 ? () => card.scrollIntoView({ behavior: "smooth", block: "start" }) : () => openAbout(places2);
}

// tsc/pilot/page/core/change-drafts.js
var ChangeDrafts = class {
  store;
  words;
  /** Promise: starts with the words an earlier visit left on the device, or none. */
  constructor(store) {
    this.store = store;
    this.words = {};
    try {
      const saved = JSON.parse(store.read() ?? "{}");
      if (typeof saved === "object" && saved !== null && !Array.isArray(saved)) {
        for (const [id, text] of Object.entries(saved))
          if (typeof text === "string")
            this.words[id] = text;
      }
    } catch {
    }
  }
  /** Promise: his unsent words for this forecast, or "" when there are none. */
  read(forecastId) {
    return this.words[forecastId] ?? "";
  }
  /** Promise: keeps these words for this forecast (none when empty); answers whether the device kept them. */
  write(forecastId, text) {
    if (text === "")
      delete this.words[forecastId];
    else
      this.words[forecastId] = text;
    try {
      return this.store.write(JSON.stringify(this.words));
    } catch {
      return false;
    }
  }
  /** Promise: the words for this forecast are gone; called once they are sent. */
  clear(forecastId) {
    this.write(forecastId, "");
  }
};

// tsc/pilot/page/app/main.js
var CATCH_UP_EVERY_MS = 1e4;
var UNREADABLE_RETRY_MS = 12e4;
var lastCatchUp = 0;
function deviceStore(key) {
  return {
    read: () => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    write: (text) => {
      try {
        localStorage.setItem(key, text);
        return true;
      } catch {
        return false;
      }
    }
  };
}
function must(id, kind) {
  const node = document.getElementById(id);
  if (!(node instanceof kind))
    throw new Error(`The page is missing #${id}.`);
  return node;
}
function newId() {
  return newActionId(globalThis.crypto);
}
function device() {
  return window.matchMedia("(pointer: coarse)").matches ? "phone" : "desktop";
}
var places = {
  title: must("title", HTMLButtonElement),
  about: must("about", HTMLElement),
  aboutLines: must("about-lines", HTMLElement),
  strip: must("strip", HTMLButtonElement),
  stripText: must("strip-text", HTMLElement),
  stripAbout: must("strip-about", HTMLElement),
  notice: must("notice", HTMLElement),
  layout: must("layout", HTMLElement),
  playLabel: must("play-label", HTMLElement),
  playFrame: must("play-frame", HTMLElement),
  playControls: must("play-controls", HTMLElement),
  playMore: must("play-more", HTMLDetailsElement),
  playMoreLines: must("play-more-lines", HTMLElement),
  playPanel: must("play-panel", HTMLElement),
  sayLabel: must("say-label", HTMLElement),
  sayBox: must("say-box", HTMLTextAreaElement),
  saySend: must("say-send", HTMLButtonElement),
  sayWhy: must("say-why", HTMLElement),
  sayNote: must("say-note", HTMLElement),
  sayCancel: must("say-cancel", HTMLButtonElement),
  cards: must("cards", HTMLElement)
};
var config = choosePage({ backend: document.documentElement.dataset.backend, project: document.documentElement.dataset.project });
var projectId = config.backend === "unavailable" ? "" : config.projectId;
var prefix = config.backend === "unavailable" ? "unfold.page.unavailable." : config.storagePrefix;
var canAnswerReading = config.backend !== "unavailable" && config.canAnswerReading;
var standInStore = deviceStore(`${prefix}stand-in`);
function loadStandIn() {
  try {
    const saved = standInStore.read();
    if (saved !== null)
      return new StandInBackend(JSON.parse(saved));
  } catch {
  }
  return new StandInBackend(sampleState());
}
var refusing = {
  snapshot: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  changesSince: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  lookUpRemark: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  sendRemark: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  correctReading: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  answerForecast: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  playVersion: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  goBack: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  acceptGame: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  openPlay: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  playInput: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  acknowledgeStop: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  retryReading: async () => ({ outcome: "refused", failure: { code: "project-unknown" } }),
  checkAgain: async () => ({ outcome: "refused", failure: { code: "project-unknown" } })
};
var standIn = config.backend === "stand-in" ? loadStandIn() : null;
var secret = config.backend === "live" ? tabSessionSecret() : null;
var backend = standIn ?? (secret !== null ? new HttpBackend("", secret) : refusing);
var disconnected = () => secret !== null && secret.read() === null;
if (standIn !== null)
  standIn.switches.noConnection = !navigator.onLine;
var draft = new DraftKeeper(deviceStore(`${prefix}draft`));
var changeDrafts2 = new ChangeDrafts(deviceStore(`${prefix}change-words`));
keepChangeWordsIn(changeDrafts2);
var outbox = new Outbox(deviceStore(`${prefix}outbox`), () => draw());
var session = new Session(backend, projectId, outbox, () => draw());
var retryTimer;
function shownVersion() {
  const view = session.view();
  if (view === null || switchingTo(view, outbox.entries(), session.play()) !== null)
    return "not-yet-known";
  return view.project.playing;
}
function draw() {
  draft.settle(shownVersion());
  const screen = buildScreen({
    view: session.view(),
    reach: session.reach(),
    entries: outbox.entries(),
    draft: draft.current(),
    draftKept: draft.keptOnDevice(),
    connected: navigator.onLine,
    disconnected: disconnected(),
    canAnswerReading,
    examples: config.backend === "stand-in",
    now: /* @__PURE__ */ new Date(),
    play: session.play(),
    message: session.message()
  });
  render(places, screen, onAct);
  if (places.sayBox.value !== draft.current().text)
    places.sayBox.value = draft.current().text;
}
function keepStandIn() {
  if (standIn !== null)
    standInStore.write(JSON.stringify(standIn.state()));
}
async function catchUpNow() {
  if (disconnected())
    return draw();
  lastCatchUp = Date.now();
  await session.catchUp();
  keepStandIn();
  openPlayWhenMoved();
}
async function sendNow() {
  window.clearTimeout(retryTimer);
  if (disconnected())
    return draw();
  await session.send();
  keepStandIn();
  openPlayWhenMoved();
  const waiting = outbox.entries().filter((entry) => entry.state.kind === "saved");
  if (waiting.length > 0) {
    retryTimer = window.setTimeout(() => void sendNow(), retryDelayMs(Math.max(...waiting.map((entry) => entry.tries))));
  }
}
function sendWhatWasTyped() {
  if (disconnected())
    return;
  const action = draft.toAction({ projectId, actionId: newId(), device: device(), writtenAt: (/* @__PURE__ */ new Date()).toISOString() });
  if (action === null)
    return;
  if (outbox.add(action).kind === "id-taken")
    return;
  draft.clear();
  draw();
  void sendNow();
}
function onAct(act) {
  if (disconnected() && sends(act))
    return;
  switch (act.do) {
    case "reading-right":
      if (outbox.add({
        kind: "correct-reading",
        projectId,
        actionId: newId(),
        remarkId: act.remarkId,
        remarkRevision: act.revision,
        verdict: { kind: "right" }
      }).kind !== "id-taken")
        void sendNow();
      break;
    case "reading-wrong":
      draft.startCorrection({ remarkId: act.remarkId, revision: act.revision, remarkWords: act.words });
      draw();
      places.sayBox.focus();
      break;
    case "try-again":
      outbox.tryAgain(act.actionId);
      void sendNow();
      break;
    case "send-as-new":
      outbox.sendAsNew(act.actionId, newId());
      void sendNow();
      break;
    case "remove":
      outbox.remove(act.actionId);
      break;
    case "put-back": {
      const entry = outbox.entries().find((item) => item.action.actionId === act.actionId);
      if (entry?.action.kind !== "send-remark")
        return;
      const result = putBackIntoSay(outbox, draft, act.actionId, act.how, act.sameVersion ? entry.action.aboutVersion : shownVersion());
      draw();
      if (result === "moved")
        places.sayBox.focus();
      break;
    }
    case "open-play-again":
      void session.openPlay();
      break;
    case "finish-say-first":
      places.sayBox.focus();
      places.sayBox.scrollIntoView({ behavior: "smooth", block: "center" });
      break;
    case "answer-question":
      break;
    case "answer": {
      if (outbox.entries().some((entry) => entry.action.kind === "send-remark" && entry.action.follows === act.remarkId))
        return;
      const action = answerAction(act, projectId, newId(), device(), (/* @__PURE__ */ new Date()).toISOString());
      if (outbox.add(action).kind === "id-taken")
        return;
      changeDrafts2.clear(`answer:${act.remarkId}`);
      session.clearMessage();
      void sendNow();
      break;
    }
    case "version":
    case "forecast":
    case "acknowledge":
    case "retry-reading":
    case "check-again":
    case "reroll": {
      const action = actionFor(act, projectId, newId());
      if (action === null || outbox.add(action).kind === "id-taken")
        return;
      if (action.kind === "answer-forecast" && action.answer.kind === "change-it")
        changeDrafts2.clear(action.forecastId);
      session.clearMessage();
      void sendNow();
      break;
    }
  }
}
function openPlayWhenMoved() {
  if (disconnected())
    return;
  const selection = session.view()?.project.delivery?.selectionRevision;
  const state = session.play();
  if (selection === void 0 || state.kind === "opening" || openedFor(state) === selection)
    return;
  void session.openPlay();
}
places.saySend.addEventListener("click", sendWhatWasTyped);
places.sayCancel.addEventListener("click", () => {
  draft.cancelCorrection();
  draw();
});
places.sayBox.addEventListener("input", () => {
  draft.type(places.sayBox.value, shownVersion());
  draw();
});
places.title.addEventListener("click", () => {
  if (places.about.hidden)
    openAbout(places);
  else {
    places.about.hidden = true;
    places.title.setAttribute("aria-expanded", "false");
  }
});
window.addEventListener("online", () => {
  if (standIn !== null)
    standIn.switches.noConnection = false;
  void sendNow().then(catchUpNow);
});
window.addEventListener("offline", () => {
  if (standIn !== null)
    standIn.switches.noConnection = true;
  draw();
});
window.setInterval(() => {
  if (session.reach().kind === "unreadable" && Date.now() - lastCatchUp < UNREADABLE_RETRY_MS)
    return;
  void catchUpNow();
}, CATCH_UP_EVERY_MS);
document.getElementById("no-start")?.remove();
draw();
void catchUpNow().then(sendNow);
