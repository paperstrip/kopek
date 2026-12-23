/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './app.js', './money.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
