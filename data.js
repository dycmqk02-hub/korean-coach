/* Korean Coach PC — chapter data (3 levels × 3 categories × 20 chapters = 180) */
'use strict';

const LEVELS = [
  { id: 'beginner', name: 'Beginner', cefr: 'A2', ko: 'Short, polite sentences for everyday basics (about TOPIK 1–2)' },
  { id: 'intermediate', name: 'Intermediate', cefr: 'B1–B2', ko: 'Share opinions and reasons on familiar topics (about TOPIK 3–4)' },
  { id: 'advanced', name: 'Advanced', cefr: 'C1', ko: 'Abstract topics, nuance and formal speech (about TOPIK 5–6)' }
];

const CATEGORIES = [
  { id: 'daily', name: 'Daily Conversation', ko: '일상 회화', dsc: 'Handle real situations of life in Korea: cafés, the subway, hospitals, banks and more', tag: 'free' },
  { id: 'small', name: 'Small Talk', ko: '스몰토크', dsc: "3 stories from today's Korean news + 17 small-talk topics Koreans love", tag: 'hot' },
  { id: 'business', name: 'Business Korean', ko: '비즈니스', dsc: 'Korean for your own job (enter it in Settings)', tag: 'new' }
];

/* [Beginner, Intermediate, Advanced] */
const CHAPTERS_RAW = {
  daily: [
    ['Introducing yourself', 'Getting to know a new neighbor', 'Making a good first impression at a gathering'],
    ['Ordering at a Korean café', 'Customizing your drink and asking about menu items', 'Fixing a wrong order politely'],
    ['Shopping at a convenience store', 'Asking about 1+1 deals and points cards', 'Returning or exchanging an item'],
    ['Taking the subway with a T-money card', 'Transferring lines and asking for directions', 'Handling a lost card or a missed last train'],
    ['Taking a taxi', 'Giving directions to the driver and paying', 'Sorting out a wrong route or fare'],
    ['Ordering at a Korean restaurant', 'Asking for side dishes, spice level and the bill', 'Booking a table for a group dinner (hoesik)'],
    ['Ordering food on a delivery app', 'Calling the restaurant about a late delivery', 'Writing and discussing a review'],
    ['Seeing a doctor at a clinic', 'Explaining symptoms and getting a prescription', 'Understanding insurance and medical costs'],
    ['Buying medicine at a pharmacy', 'Asking how to take your medicine', 'Asking about side effects and alternatives'],
    ['Opening a bank account', 'Sending money and using a banking app', 'Discussing loans, savings and fees'],
    ['Getting a phone plan', 'Comparing plans and fixing a billing issue', 'Negotiating a contract or cancellation'],
    ['Finding a place to live', 'Viewing a one-room apartment with a realtor', 'Understanding jeonse, wolse and the lease'],
    ['At the hair salon', 'Describing the style you want', 'Handling a haircut you did not ask for'],
    ['At the post office', 'Sending a package overseas', 'Tracking and complaining about a lost parcel'],
    ['Visiting the immigration office', 'Applying for a residence card', 'Extending or changing your visa'],
    ['Sorting trash and recycling', 'Asking a neighbor about the recycling rules', 'Resolving a noise or trash issue with neighbors'],
    ['Asking for directions', 'Finding a place using a map app', 'Helping a lost tourist'],
    ['At the gym or a sports center', 'Signing up for a class and asking about the schedule', 'Pausing or canceling a membership'],
    ['Making a reservation by phone', 'Changing or canceling a reservation', 'Handling a double booking'],
    ['Getting help in an emergency', 'Calling 119 and explaining the situation', 'Reporting a lost item at a police box']
  ],
  small: [
    ...Array.from({ length: 3 }, (_, i) => {
      const t = `Today's News #${i + 1}`;
      return [t, t, t];
    }),
    ['Weather: today and the forecast', 'Weather: the four seasons in Korea', 'Weather: fine dust, monsoon and daily life'],
    ['Weekend plans', 'What you did last weekend', 'Work-life balance and rest'],
    ['Sports: your favorite team', 'Baseball and cheering culture', 'Sports stars and league issues'],
    ['K-dramas you watch', 'Recommending a drama or variety show', 'What makes K-content popular worldwide'],
    ['Korean food you like', 'Recommending a restaurant', 'Comparing food cultures'],
    ['Places you have visited in Korea', 'Planning a trip to Jeju or Busan', 'Local travel and overtourism'],
    ['Pets', 'Funny pet stories', 'Adopting pets and responsibility'],
    ['Hobbies', 'How you got into your hobby', 'What hobbies mean to you'],
    ['Holidays: Chuseok and Seollal', 'Family traditions on holidays', 'How holidays are changing in Korea'],
    ['Work and commute', 'Remote work and commuting stories', 'The future of work in Korea'],
    ['Café culture', 'Your favorite café and study spots', 'Why Koreans love cafés'],
    ['Movies you watched recently', 'Recommending a Korean movie', 'Reviews, film festivals and streaming'],
    ['Music you listen to', 'K-pop, concerts and fan culture', 'Music tastes across generations'],
    ['Your neighborhood', 'Moving and finding a new home', 'Life in Seoul vs other cities'],
    ['Exercise and staying active', 'Hiking, running and gym routines', 'Sleep, stress and burnout'],
    ['Shopping: what you bought', 'Online shopping and sales', 'Consumer trends in Korea'],
    ['Your phone and favorite apps', 'New gadgets and smart homes', 'Screen time and digital habits']
  ],
  // Business / Academic chapters are generated from the job you enter in Settings.
  business: Array.from({ length: 20 }, () => ['', '', ''])
};

const BUSINESS_AREAS = Array.from({ length: 20 }, () => '');

function buildChapters() {
  const list = [];
  LEVELS.forEach((lv, li) => {
    CATEGORIES.forEach(cat => {
      CHAPTERS_RAW[cat.id].forEach((row, i) => {
        const isNews = cat.id === 'small' && i < 3;
        list.push({
          id: `${lv.id}-${cat.id}-${i + 1}`,
          level: lv.id,
          category: cat.id,
          number: i + 1,
          title: row[li],
          area: '',
          news: isNews
        });
      });
    });
  });
  return list;
}

const CHAPTERS = buildChapters();
