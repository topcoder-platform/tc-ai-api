/**
 * What challenge-search-agent is for, as shown to the scope guard's judge, and
 * what a user is told when a request falls outside it. Kept apart from the
 * agent so the live eval (tests/integration/challenge-search) can load it
 * without the agent's tools.
 */
export const CHALLENGE_SEARCH_SCOPE = `Looking things up on the Topcoder platform: finding challenges, a specific challenge's details, status, phases, prizes, winners and the people on it; projects, their teams, activity and clients; a client's projects; finding Topcoder members by skills or availability; a member's profile, ratings, skills and history.`;

export const CHALLENGE_SEARCH_DECLINE_MESSAGE =
    "That's outside what I can help with here. I can look up Topcoder challenges, projects, clients and members — what would you like to find?";
