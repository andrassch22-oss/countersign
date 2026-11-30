/*
 * Labelled descriptions that are NOT in the training data.
 * Loaded by the tests and by the Evidence tab of the app.
 *  - TUNING was used to choose the classifier temperature and the confidence threshold.
 *  - HELDOUT was written at the same time and never used to choose anything.
 * Numbers quoted in docs/EVIDENCE.md come from HELDOUT.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CountersignPhrases = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const TUNING = [
  ['travel', 'Train to Vienna for the partner meeting'],
  ['travel', 'Taxi back from the venue with the boxes'],
  ['travel', 'Two bus tickets to the secondary school visit'],
  ['travel', 'Parking fee while unloading at the conference'],
  ['travel', 'Flight for our keynote speaker'],
  ['catering', 'Pizza for the volunteers after the workshop'],
  ['catering', 'Coffee and croissants for the jury briefing'],
  ['catering', 'Lunch sandwiches for the organisers'],
  ['catering', 'Soft drinks and snacks for the open day'],
  ['catering', 'Dinner with the two mentors after the final'],
  ['supplies', 'Sticky notes and markers for the ideation session'],
  ['supplies', 'Lanyards and badges for all participants'],
  ['supplies', 'Extension cable and batteries'],
  ['supplies', 'Medals for the top three teams'],
  ['supplies', 'Paper clips, staples and envelopes'],
  ['printing', 'Posters for the autumn recruitment'],
  ['printing', 'Flyers printed for the school roadshow'],
  ['printing', 'Instagram ads to promote registration'],
  ['printing', 'Roll-up banner with the new logo'],
  ['printing', 'Certificates printed on thick card'],
  ['software', 'Zoom licence for the online qualifier'],
  ['software', 'Canva subscription for the design team'],
  ['software', 'Renewal of our website domain'],
  ['software', 'Typeform plan for the sign-up form'],
  ['software', 'Hosting bill for the competition website'],
  ['venue', 'Hire of the lecture hall for the final'],
  ['venue', 'Projector rental for the award evening'],
  ['venue', 'Microphones and speakers hired for the ceremony'],
  ['venue', 'Deposit to book the event hall'],
  ['venue', 'Chairs and tables rented for the fair'],
];

  const HELDOUT = [
  ['travel', 'Rail tickets for three volunteers going to Debrecen'],
  ['travel', 'Uber to the airport to collect a judge'],
  ['travel', 'Petrol for the van carrying the stand'],
  ['travel', 'One night in a hotel for the visiting lecturer'],
  ['travel', 'Monthly tram pass for the events coordinator'],
  ['catering', 'Bakery order: pastries for Saturday morning'],
  ['catering', 'Water bottles and fruit for competitors'],
  ['catering', 'Takeaway burgers during the overnight build'],
  ['catering', 'Cake and juice for the farewell party'],
  ['catering', 'Restaurant lunch with the sponsor contact'],
  ['supplies', 'Whiteboard pens and a flipchart pad'],
  ['supplies', 'Trophy for the winning school'],
  ['supplies', 'Toner and A4 paper for the office printer'],
  ['supplies', 'HDMI cable for the borrowed laptop'],
  ['supplies', 'Folders to hand out with the certificates'],
  ['printing', 'Leaflets for the freshers fair'],
  ['printing', 'Volunteer t-shirts with the logo printed'],
  ['printing', 'Boosted Facebook post for applications'],
  ['printing', 'Copy shop: 200 task sheets photocopied'],
  ['printing', 'Brochures to give to sponsors'],
  ['software', 'Notion plan for the organising committee'],
  ['software', 'Mailchimp fee for the monthly newsletter'],
  ['software', 'Adobe licence for the video editor'],
  ['software', 'Extra cloud storage for event photos'],
  ['software', 'Annual SSL certificate for our site'],
  ['venue', 'Auditorium rental for the gala'],
  ['venue', 'Sound technician and PA hire at the hall'],
  ['venue', 'Tent hire for the outdoor info stand'],
  ['venue', 'Meeting room booked at the coworking space'],
  ['venue', 'Stage lighting hired for the closing night'],
];

  return { TUNING, HELDOUT };
});
