/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '"Inter Variable"',
          '"Noto Sans SC Variable"',
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Segoe UI"',
          'sans-serif',
        ],
        heading: [
          '"Inter Variable"',
          '"Noto Sans SC Variable"',
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          'sans-serif',
        ],
        mono: [
          '"Inter Variable"',
          'ui-monospace',
          'SFMono-Regular',
          '"Cascadia Code"',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
      fontSize: {
        '2xs': ['11px', { lineHeight: '1.35' }],
        xs: ['12px', { lineHeight: '1.4' }],
        sm: ['13px', { lineHeight: '1.45' }],
        base: ['14px', { lineHeight: '1.55' }],
        md: ['15px', { lineHeight: '1.55' }],
        title: ['16px', { lineHeight: '1.4' }],
        lg: ['17px', { lineHeight: '1.35' }],
        xl: ['20px', { lineHeight: '1.3' }],
      },
    },
  },
  plugins: [],
};
