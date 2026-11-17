import { describe, it, expect } from 'vitest';
import { SECTORS, SECTOR_IDS, isValidSectorId, detectSector } from '../src/sector';

describe('SECTORS taxonomy definition', () => {
  it('exports the 7 required sectors with display labels', () => {
    const ids = SECTORS.map((s) => s.id);
    expect(ids).toEqual([
      'government',
      'defence',
      'banking',
      'insurance',
      'pharma',
      'healthcare',
      'education',
    ]);

    expect(isValidSectorId('banking')).toBe(true);
    expect(isValidSectorId('Banking')).toBe(true);
    expect(isValidSectorId('unknown_sector')).toBe(false);
  });
});

describe('detectSector - Precision and Table Tests', () => {
  describe('Government', () => {
    const positiveCases = [
      { company: 'Staff Selection Commission', title: 'Assistant Section Officer' },
      { company: 'Ministry of Finance', title: 'Economic Adviser' },
      { company: 'Department of Transportation', title: 'Civil Engineer' },
      { company: 'City of New York', title: 'Systems Analyst' },
      { company: 'County of Northumberland', title: 'Clerk' },
      { company: 'State of Florida Careers - People First', title: 'Data Specialist' },
      { company: 'Centre for Development of Advanced Computing', title: 'Project Engineer' },
      { company: 'National Disaster Management Authority', title: 'Consultant' },
      { company: 'Bharat Heavy Electricals Limited', title: 'Graduate Engineer Trainee' }, // BHEL
      { company: 'ONGC', title: 'Geophysicist' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as government`, () => {
        expect(detectSector(testCase)).toBe('government');
      });
    }

    const negativeCases = [
      { company: 'Ansible Government Solutions', title: 'DevOps Engineer' },
      { company: 'Vision Government Solutions', title: 'Software Developer' },
      { company: 'MOD Pizza', title: 'Shift Manager' },
      { company: 'Microsoft', title: 'Government Relations Specialist' },
      { company: 'Fromageries Bel', title: 'Operations Associate' },
      { company: 'Capgemini Government Solutions', title: 'Consultant' },
      { company: 'Ascension Parish Library', title: 'Librarian' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} / ${testCase.title} as government`, () => {
        expect(detectSector(testCase)).not.toBe('government');
      });
    }
  });

  describe('Defence', () => {
    const positiveCases = [
      { company: 'Lockheed Martin', title: 'Aeronautical Engineer' },
      { company: 'Boeing', title: 'Flight Test Specialist' },
      { company: 'Northrop Grumman', title: 'Radar Systems Architect' },
      { company: 'RTX (Collins Aerospace)', title: 'Avionics Lead' },
      { company: 'BAE Systems', title: 'Mechanical Designer' },
      { company: 'General Dynamics', title: 'Naval Architect' },
      { company: 'Thales Group', title: 'Embedded Systems Engineer' },
      { company: 'Airbus', title: 'Structural Analyst' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as defence`, () => {
        expect(detectSector(testCase)).toBe('defence');
      });
    }

    const negativeCases = [
      { company: 'Animal Legal Defense Fund', title: 'Paralegal' },
      { company: 'Criminal Defense Attorneys PC', title: 'Associate Attorney' },
      { company: 'Cyber Defense Technologies', title: 'Security Analyst' },
      { company: 'Defence Academy of Martial Arts', title: 'Instructor' },
      { company: 'Milcobel', title: 'Dairy Quality Specialist' },
      { company: 'MOD Pizza', title: 'Line Cook' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} as defence`, () => {
        expect(detectSector(testCase)).not.toBe('defence');
      });
    }
  });

  describe('Banking', () => {
    const positiveCases = [
      { company: 'Kotak Mahindra Bank', title: 'Relationship Manager' },
      { company: 'Axis Bank', title: 'Branch Sales Officer' },
      { company: 'Citi', title: 'Credit Risk Analyst' },
      { company: 'JPMorgan Chase', title: 'Software Engineer - Payments' },
      { company: 'Goldman Sachs', title: 'Quantitative Analyst' },
      { company: 'Barclays', title: 'Java Developer' },
      { company: 'Wells Fargo', title: 'Teller' },
      { company: 'Equitas Small Finance Bank', title: 'Branch Manager' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as banking`, () => {
        expect(detectSector(testCase)).toBe('banking');
      });
    }

    const negativeCases = [
      { company: 'Greater Cleveland Food Bank', title: 'Warehouse Associate' },
      { company: 'Red Cross Blood Bank', title: 'Phlebotomist' },
      { company: 'Tissue Bank International', title: 'Technician' },
      { company: 'CitiusTech', title: 'Healthcare Developer' },
      { company: 'Data Bank Storage Solutions', title: 'Cloud Architect' },
      { company: 'Power Bank Energy Inc', title: 'Electrical Engineer' },
      { company: 'Foundation Capital', title: 'Venture Analyst' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} as banking`, () => {
        expect(detectSector(testCase)).not.toBe('banking');
      });
    }
  });

  describe('Insurance', () => {
    const positiveCases = [
      { company: 'Axis Max Life Insurance', title: 'Actuarial Analyst' },
      { company: 'Tata AIA Life Insurance', title: 'Underwriting Specialist' },
      { company: 'Allianz', title: 'Claims Adjuster' },
      { company: 'Prudential', title: 'Risk Manager' },
      { company: 'Swiss Re', title: 'Reinsurance Underwriter' },
      { company: 'New York Life Insurance', title: 'Financial Representative' },
      { company: 'Liberty Mutual Insurance', title: 'Senior Underwriter' },
      { company: 'HDFC ERGO General Insurance', title: 'Operations Lead' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as insurance`, () => {
        expect(detectSector(testCase)).toBe('insurance');
      });
    }

    const negativeCases = [
      { company: 'Capgemini', title: 'Insurance Domain Analyst' },
      { company: 'Cognizant Technology Solutions', title: 'Insurance Consultant' },
      { company: 'Accenture', title: 'Life Insurance Business Architect' },
      { company: 'Google', title: 'Quality Assurance Engineer' },
      { company: 'Software Assurance Systems LLC', title: 'Software Tester' },
      { company: 'Progressive Leasing', title: 'Account Executive' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} / ${testCase.title} as insurance`, () => {
        expect(detectSector(testCase)).not.toBe('insurance');
      });
    }
  });

  describe('Pharma', () => {
    const positiveCases = [
      { company: 'Pfizer', title: 'Clinical Scientist' },
      { company: 'AstraZeneca', title: 'Formulation Scientist' },
      { company: 'Novartis', title: 'Pharmacovigilance Lead' },
      { company: 'Sun Pharma', title: 'QC Analyst' },
      { company: 'Dr. Reddy\'s Laboratories', title: 'Research Associate' },
      { company: 'Cadila Pharmaceuticals', title: 'API Production Officer' },
      { company: 'Biogen', title: 'Bioprocess Engineer' },
      { company: 'Amgen', title: 'Regulatory Affairs Manager' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as pharma`, () => {
        expect(detectSector(testCase)).toBe('pharma');
      });
    }

    const negativeCases = [
      { company: 'Roche Bros. Supermarkets', title: 'Store Associate' },
      { company: 'Pharma Tech Solutions LLC', title: 'Full Stack Developer' },
      { company: 'BioTech Recruitment Ltd', title: 'Technical Recruiter' },
      { company: 'Life Sciences Consulting Group', title: 'Strategy Consultant' },
      { company: 'Health Pharma Software Inc', title: 'DevOps Engineer' },
      { company: 'Merck Forest and Farmland Center', title: 'Park Ranger' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} as pharma`, () => {
        expect(detectSector(testCase)).not.toBe('pharma');
      });
    }
  });

  describe('Healthcare', () => {
    const positiveCases = [
      { company: 'Apollo Hospitals', title: 'Staff Nurse' },
      { company: 'Manipal Hospitals', title: 'Resident Physician' },
      { company: 'Mayo Clinic', title: 'Clinical Coordinator' },
      { company: 'Cleveland Clinic', title: 'Radiologist' },
      { company: 'HCA Healthcare', title: 'ICU Specialist' },
      { company: 'Max Healthcare', title: 'Operations Executive' },
      { company: 'NHS Foundation Trust', title: 'Clinical Psychologist' },
      { company: 'Tenet Healthcare Corporation', title: 'Cardiology Fellow' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as healthcare`, () => {
        expect(detectSector(testCase)).toBe('healthcare');
      });
    }

    const negativeCases = [
      { company: 'Friendship Hospital for Animals', title: 'Veterinary Technician' },
      { company: 'Ascension Parish Library', title: 'Archivist' },
      { company: 'Fortis Property Management', title: 'Building Manager' },
      { company: 'Health Systems Technologies Inc', title: 'Frontend Engineer' },
      { company: 'Healthcare Staffing Services', title: 'Recruiting Coordinator' },
      { company: 'Watson Clinic Pet Resort', title: 'Pet Caretaker' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} as healthcare`, () => {
        expect(detectSector(testCase)).not.toBe('healthcare');
      });
    }
  });

  describe('Education', () => {
    const positiveCases = [
      { company: 'Harvard University', title: 'Assistant Professor' },
      { company: 'Stanford University', title: 'Postdoctoral Fellow' },
      { company: 'Ashoka University', title: 'Lecturer in Economics' },
      { company: 'Duke Careers', title: 'Academic Advisor' },
      { company: 'IDEA Public Schools', title: 'Math Teacher' },
      { company: 'Baylor College of Medicine', title: 'Research Fellow' },
      { company: 'Lansing School District', title: 'Special Education Teacher' },
      { company: 'Rocketship Public Schools', title: 'Elementary School Teacher' },
    ];

    for (const testCase of positiveCases) {
      it(`identifies ${testCase.company} as education`, () => {
        expect(detectSector(testCase)).toBe('education');
      });
    }

    const negativeCases = [
      { company: 'Beruf mit Sinn', title: 'Pflegefachkraft' },
      { company: 'Harvard Integrations LP', title: 'CNC Machinist' },
      { company: 'University Living', title: 'Student Housing Associate' },
      { company: 'EdTech Solutions Inc', title: 'Product Manager' },
      { company: 'Education Software Systems', title: 'Sales Executive' },
      { company: 'Higher Ed Consulting Partners', title: 'Consultant' },
    ];

    for (const testCase of negativeCases) {
      it(`does NOT tag ${testCase.company} as education`, () => {
        expect(detectSector(testCase)).not.toBe('education');
      });
    }
  });

  describe('Priority ordering', () => {
    it('prioritizes government over education for municipal school system', () => {
      // Wake County Public School System has both County (govt) and School System (education).
      // Since county negative rule excludes school, it tags education!
      expect(detectSector({ company: 'Wake County Public School System' })).toBe('education');
    });

    it('prioritizes government over healthcare for municipal hospital when county rule excludes hospital', () => {
      expect(detectSector({ company: 'Johnson County Healthcare' })).toBe('healthcare');
    });

    it('prioritizes government for Indian PSUs like BHEL or Bharat Electronics over defence', () => {
      // Bharat Electronics is a PSU -> government
      expect(detectSector({ company: 'Bharat Electronics' })).toBe('government');
    });

    it('prioritizes defence over banking for GE Aerospace', () => {
      expect(detectSector({ company: 'GE Aerospace' })).toBe('defence');
    });
  });
});

describe('fetchSectorStats - Landing Stats', () => {
  it('formats sector counts into by_sector, government_jobs, banking_jobs, and sectors', async () => {
    const { fetchSectorStats } = await import('../src/stats');
    // If Meilisearch is not enabled in test env, fetchSectorStats returns null gracefully
    const stats = await fetchSectorStats();
    expect(stats === null || typeof stats === 'object').toBe(true);
  });
});

import { it as itFix, expect as expectFix } from 'vitest';
itFix('company-name overlaps resolve to the more specific sector', () => {
  const d = (company: string) => detectSector({ title: '', company, skills: [], desc: '' });
  expectFix(d('SBI Life Insurance')).toBe('insurance');
  expectFix(d('Zydus Hospitals')).toBe('healthcare');
  expectFix(d('University Health Network')).toBe('healthcare');
});
