import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  {
    files: ['web/**/*.js'],
    languageOptions: {globals: globals.browser},
  },
  {
    files: ['*.js', 'scripts/**/*.js', 'tests/**/*.js'],
    languageOptions: {globals: globals.nodeBuiltin},
  },
  {
    files: ['tests/load/**/*.js'],
    languageOptions: {globals: globals.browser},
  },
];
