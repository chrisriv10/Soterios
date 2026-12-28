'use strict';

(function exposeCredits(root, factory) {
  const credits = factory();
  if (typeof module === 'object' && module.exports) module.exports = credits;
  if (root) root.SoteriosCredits = credits;
})(typeof window !== 'undefined' ? window : globalThis, () => Object.freeze({
  creator: Object.freeze({
    name: 'Christopher Rivera',
    roleKey: 'settings.credits.creatorRole',
    profileUrl: 'https://github.com/chrisriv10'
  }),
  contributors: Object.freeze([
    { usernames: ['abi-kramer'], contributionKey: 'settings.credits.contribution.documentation' },
    { usernames: ['AliMahmoudDev'], name: 'Ali Mahmmoud', contributionKey: 'settings.credits.contribution.runtime' },
    { usernames: ['anujvishwakarma07'], name: 'Anuj Vishwakarma', contributionKey: 'settings.credits.contribution.scanThemes' },
    { usernames: ['challenge456'], name: 'Aradhya Gupta', contributionKey: 'settings.credits.contribution.documentation' },
    { usernames: ['monapdx'], name: 'Ash', contributionKey: 'settings.credits.contribution.issueTemplates' },
    { usernames: ['a7hu-15'], name: 'Ashutosh Chaudhary', contributionKey: 'settings.credits.contribution.theme' },
    { usernames: ['persianflower'], name: 'Ayesha Faquih', contributionKey: 'settings.credits.contribution.passwordTests' },
    { usernames: ['chrisriv-10'], contributionKey: 'settings.credits.contribution.documentation' },
    {
      usernames: ['deepakraog'],
      name: 'Deepak Rao Gaikwad (@deepakraog)',
      profileUrl: 'https://github.com/chrisriv10/Soterios/commit/46ee002d983c1e924f311addd3c8b55616c429df',
      profileLabelKey: 'settings.credits.commitHistory',
      contributionKey: 'settings.credits.contribution.coreFeatures'
    },
    { usernames: ['divyakrishnaraj0806-maker'], name: 'Divyasri K', contributionKey: 'settings.credits.contribution.licenseMetadata' },
    { usernames: ['honeykokane2008'], name: 'Honey Kokane', contributionKey: 'settings.credits.contribution.theme' },
    { usernames: ['Huzaifa-Jamil'], name: 'Huzaifa Jamil', contributionKey: 'settings.credits.contribution.germanTranslation' },
    { usernames: ['jay23606'], name: 'Jay', contributionKey: 'settings.credits.contribution.dependabot' },
    { usernames: ['LouisDeconinck'], name: 'Louis Deconinck', contributionKey: 'settings.credits.contribution.localizationTools' },
    { usernames: ['schvarts1'], name: 'Mayor Mayo', contributionKey: 'settings.credits.contribution.testSuite' },
    { usernames: ['mikevillari'], name: 'Michael Villari', contributionKey: 'settings.credits.contribution.startupCompatibility' },
    { usernames: ['ifauzeee'], name: 'Muhammad Ibnu Fauzi', contributionKey: 'settings.credits.contribution.networkMonitoring' },
    { usernames: ['gojocodes-all'], name: 'Owojuyigbe Oluwajomiloju', contributionKey: 'settings.credits.contribution.documentation' },
    { usernames: ['RTCreations'], name: 'R.T Projects', contributionKey: 'settings.credits.contribution.riskDocumentation' },
    {
      usernames: ['rohitbhamare-hub', 'roshanbhamare-svg'],
      name: 'Rohit Kishor Bhamare',
      contributionKey: 'settings.credits.contribution.folderMonitoring'
    },
    { usernames: ['kragent66-glitch'], name: 'Utkarsh Bhangale', contributionKey: 'settings.credits.contribution.settingsSecurity' }
  ]),
  projects: Object.freeze([
    { name: 'ClamAV', descriptionKey: 'settings.credits.project.fileScanning' },
    { name: 'Electron', descriptionKey: 'settings.credits.project.desktopRuntime' },
    { name: 'EasyList and EasyPrivacy', descriptionKey: 'settings.credits.project.filterLists' },
    { name: 'Ollama', descriptionKey: 'settings.credits.project.localModels' }
  ]),
  contributorHistoryUrl: 'https://github.com/chrisriv10/Soterios/graphs/contributors',
  thirdPartyNoticesUrl: 'https://github.com/chrisriv10/Soterios/blob/main/THIRD_PARTY_NOTICES.md',
  licenseUrl: 'https://github.com/chrisriv10/Soterios/blob/main/LICENSE'
}));
