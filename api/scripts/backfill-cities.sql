create temp table bad(k text);
insert into bad values ('remote'),('hybrid'),('onsite'),('anywhere'),('worldwide'),('india'),('usa'),('us'),('uk'),('united states'),('united kingdom'),('canada'),('germany'),('france'),('china'),('australia'),('ireland'),('netherlands'),('spain'),('italy'),('brazil'),('mexico'),('japan'),('poland'),('romania'),('sweden'),('switzerland'),
('andhra pradesh'),('assam'),('bihar'),('goa'),('gujarat'),('haryana'),('karnataka'),('kerala'),('madhya pradesh'),('maharashtra'),('odisha'),('punjab'),('rajasthan'),('tamil nadu'),('telangana'),('uttar pradesh'),('west bengal'),('delhi'),('ontario'),('quebec'),('british columbia'),('alberta'),('england'),('scotland'),('wales'),('bavaria'),
('alabama'),('alaska'),('arizona'),('arkansas'),('california'),('colorado'),('connecticut'),('delaware'),('florida'),('georgia'),('hawaii'),('idaho'),('illinois'),('indiana'),('iowa'),('kansas'),('kentucky'),('louisiana'),('maine'),('maryland'),('massachusetts'),('michigan'),('minnesota'),('mississippi'),('missouri'),('montana'),('nebraska'),('nevada'),('new hampshire'),('new jersey'),('new mexico'),('north carolina'),('north dakota'),('ohio'),('oklahoma'),('oregon'),('pennsylvania'),('rhode island'),('south carolina'),('south dakota'),('tennessee'),('texas'),('utah'),('vermont'),('virginia'),('washington'),('west virginia'),('wisconsin'),('wyoming');
create temp table known as
  select country_code cc, lower(c) k, min(c) canon, count(*) n from (select country_code, unnest(cities) c from jobs where status='active' and cities is not null) x
  where country_code is not null group by 1,2 having count(*) >= 15;
delete from known where k in (select k from bad);
drop table if exists city_backfill;
create table city_backfill as select id, canon, false as done from (
  select j.id, k.canon from jobs j
  join known k on k.cc = j.country_code and k.k = lower(btrim(regexp_replace(split_part(j.location, ',', 1), '\s*(\(.*\)|office|hq)\s*$', '', 'i')))
  where j.status='active' and j.cities is null and j.location is not null) q;
select count(*) from city_backfill;
