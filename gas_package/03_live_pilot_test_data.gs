/**
 * 03_live_pilot_test_data.gs — 100% Synthetic Schemas & Live Pilot Test Cases (MVP v0.1.0)
 * NOTICE: Strictly synthetic demo data for sandbox testing only. Zero real respondent data.
 */

function getSyntheticLiveSchema(locale) {
  var schemas = {
    en: {
  "schemaVersion": "1.0.0",
  "metadata": {
    "surveyId": "CAMPUS_LIB_DEMO",
    "instrumentVersion": "1.0.0",
    "title": "Campus Library and Service Survey (Synthetic Demo)",
    "description": "A completely synthetic demonstration questionnaire evaluating campus library study spaces, digital catalog usability, and accessibility support. Participation is voluntary and anonymous.",
    "defaultLocale": "en",
    "timezone": "UTC",
    "formulaSeparator": ",",
    "privacyDefaults": {
      "collectEmail": false,
      "requireLogin": false,
      "isQuiz": false,
      "shuffleQuestions": false,
      "allowResponseEdits": false,
      "publishSummary": false,
      "startUnpublished": true
    }
  },
  "stages": {
    "defaultStage": "PILOT",
    "allowedStages": [
      "PILOT",
      "MAIN"
    ],
    "propertyNamespacePrefix": "RSA_",
    "excludePilotFromMainQuota": true
  },
  "i18n": {
    "supportedLocales": [
      "en"
    ],
    "labels": {
      "submit": "SUBMIT",
      "consentDeclined": "Thank you for your time."
    }
  },
  "missingValuePolicy": {
    "allowOptionalSkipWithoutReason": true,
    "categories": [
      {
        "code": "NOT_ASKED_BRANCH",
        "numericCode": -98,
        "description": "Skipped due to conditional section branching"
      },
      {
        "code": "SKIPPED_UNKNOWN_REASON",
        "numericCode": -99,
        "description": "Optional item left blank by respondent"
      },
      {
        "code": "PREFER_NOT_TO_SAY",
        "numericCode": -96,
        "description": "Explicit refusal option selected"
      },
      {
        "code": "NOT_APPLICABLE",
        "numericCode": -95,
        "description": "Explicit not-applicable option selected"
      }
    ]
  },
  "respondentCategories": [
    {
      "categoryId": "UNDERGRAD",
      "label": "Undergraduate Student",
      "rule": "ROLE == 'Undergraduate'",
      "countInUniqueTarget": true
    },
    {
      "categoryId": "GRADUATE",
      "label": "Graduate Student",
      "rule": "ROLE == 'Graduate'",
      "countInUniqueTarget": true
    },
    {
      "categoryId": "GENERAL_VISITOR",
      "label": "Faculty / Staff / Visitor",
      "rule": "ROLE == 'Faculty or Staff'",
      "countInUniqueTarget": false
    }
  ],
  "quotaMonitoring": {
    "enabled": true,
    "mode": "FIXED_TARGET",
    "baselineTotal": 0,
    "baselineTarget": 0,
    "targetMin": 50,
    "targetMax": 100,
    "comparisonCapWarning": 25
  },
  "duplicateDetection": {
    "exactByFormResponseId": true,
    "softWindowMinutes": 3,
    "autoDeleteSoftDuplicates": false,
    "fingerprintFields": [
      "AGE_YRS",
      "ROLE",
      "SAT_SPACE",
      "SAT_CATALOG",
      "SAT_WIFI"
    ]
  },
  "sections": [
    {
      "sectionId": "SEC_CONSENT",
      "title": "Informed Consent",
      "description": "Your answers are anonymous and used only for testing Research Survey Automation.",
      "defaultNext": "SUBMIT",
      "questions": [
        {
          "fieldCode": "CONSENT",
          "type": "MULTIPLE_CHOICE",
          "role": "CONSENT",
          "title": "Do you voluntarily agree to participate in this demonstration survey?",
          "required": true,
          "options": [
            "Yes, I agree",
            "No, I do not agree"
          ],
          "branches": {
            "Yes, I agree": "SEC_AGE_GATE",
            "No, I do not agree": "SUBMIT"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_AGE_GATE",
      "title": "Eligibility Check",
      "defaultNext": "SUBMIT",
      "questions": [
        {
          "fieldCode": "AGE_GATE",
          "type": "MULTIPLE_CHOICE",
          "role": "SCREENING",
          "title": "Are you 18 years of age or older?",
          "helpText": "Native Google Forms branching gate (numeric inputs cannot branch directly).",
          "required": true,
          "options": [
            "Yes, 18 or older",
            "No, under 18"
          ],
          "branches": {
            "Yes, 18 or older": "SEC_CORE",
            "No, under 18": "SUBMIT"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_CORE",
      "title": "Library Service Ratings",
      "description": "Rate from 1 (Strongly Disagree) to 5 (Strongly Agree). Leave blank if not experienced.",
      "defaultNext": "SEC_PROFILE",
      "questions": [
        {
          "fieldCode": "AGE_YRS",
          "type": "TEXT",
          "role": "SCREENING",
          "title": "What is your age in full years?",
          "required": true,
          "validation": {
            "kind": "INTEGER_RANGE",
            "min": 18,
            "max": 100,
            "errorText": "Enter a whole number between 18 and 100."
          }
        },
        {
          "fieldCode": "SAT_SPACE",
          "type": "SCALE",
          "role": "CORE_ITEM",
          "title": "Quiet study spaces are easy to find during peak hours.",
          "required": false,
          "scaleBounds": {
            "min": 1,
            "max": 5,
            "minLabel": "Strongly Disagree",
            "maxLabel": "Strongly Agree"
          }
        },
        {
          "fieldCode": "SAT_CATALOG",
          "type": "SCALE",
          "role": "CORE_ITEM",
          "title": "The online library catalog is easy to search on a mobile device.",
          "required": false,
          "scaleBounds": {
            "min": 1,
            "max": 5,
            "minLabel": "Strongly Disagree",
            "maxLabel": "Strongly Agree"
          }
        },
        {
          "fieldCode": "SAT_WIFI",
          "type": "SCALE",
          "role": "CORE_ITEM",
          "title": "Campus library Wi-Fi connectivity is reliable throughout the building.",
          "required": false,
          "scaleBounds": {
            "min": 1,
            "max": 5,
            "minLabel": "Strongly Disagree",
            "maxLabel": "Strongly Agree"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_PROFILE",
      "title": "Visitor Profile & Support Needs",
      "defaultNext": "SEC_FOLLOWUP_SKIP",
      "questions": [
        {
          "fieldCode": "ROLE",
          "type": "MULTIPLE_CHOICE",
          "role": "PROFILE",
          "title": "What is your primary role on campus?",
          "required": false,
          "options": [
            "Undergraduate",
            "Graduate",
            "Faculty or Staff",
            "Prefer not to say"
          ]
        },
        {
          "fieldCode": "USED_ASSIST",
          "type": "MULTIPLE_CHOICE",
          "role": "EXPERIENCE",
          "title": "Did you request librarian assistance during your last visit?",
          "required": false,
          "options": [
            "Yes",
            "No",
            "Not sure"
          ],
          "branches": {
            "Yes": "SEC_ASSIST_DETAIL",
            "No": "SEC_FOLLOWUP_SKIP",
            "Not sure": "SEC_FOLLOWUP_SKIP"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_ASSIST_DETAIL",
      "title": "Librarian Assistance Details",
      "defaultNext": "SEC_FOLLOWUP_SKIP",
      "questions": [
        {
          "fieldCode": "ASSIST_TOPICS",
          "type": "CHECKBOX",
          "role": "EXPERIENCE",
          "title": "Which topics did you request help with?",
          "required": false,
          "options": [
            "Finding books",
            "Citation tools",
            "Database access",
            "Accessibility equipment",
            "None of the above"
          ],
          "exclusiveOptions": [
            "None of the above"
          ],
          "allowOther": true
        }
      ]
    },
    {
      "sectionId": "SEC_FOLLOWUP_SKIP",
      "title": "Closing & Distribution Channel",
      "defaultNext": "SUBMIT",
      "questions": [
        {
          "fieldCode": "SUGGESTION",
          "type": "PARAGRAPH_TEXT",
          "role": "EXPERIENCE",
          "title": "What single improvement would most help your library experience?",
          "required": false
        },
        {
          "fieldCode": "CHANNEL",
          "type": "MULTIPLE_CHOICE",
          "role": "METADATA",
          "title": "How did you access this survey?",
          "required": false,
          "options": [
            "Campus messaging link",
            "Library desk QR code",
            "Other"
          ]
        }
      ]
    }
  ]
},
    id: {
  "schemaVersion": "1.0.0",
  "metadata": {
    "surveyId": "COMM_SVC_DEMO_ID",
    "instrumentVersion": "1.0.0",
    "title": "Survei Kepuasan Layanan Komunitas (Contoh Sintetis)",
    "description": "Kuesioner contoh sintetis sepenuhnya fiktif untuk menguji Research Survey Automation dalam Bahasa Indonesia mengenai kemudahan layanan balai warga, kejelasan informasi, dan kenyamanan ruang tunggu. Pengisian bersifat sukarela dan anonim.",
    "defaultLocale": "id",
    "timezone": "Asia/Jakarta",
    "formulaSeparator": ";",
    "privacyDefaults": {
      "collectEmail": false,
      "requireLogin": false,
      "isQuiz": false,
      "shuffleQuestions": false,
      "allowResponseEdits": false,
      "publishSummary": false,
      "startUnpublished": true
    }
  },
  "stages": {
    "defaultStage": "PILOT",
    "allowedStages": [
      "PILOT",
      "MAIN"
    ],
    "propertyNamespacePrefix": "RSA_",
    "excludePilotFromMainQuota": true
  },
  "i18n": {
    "supportedLocales": [
      "id"
    ],
    "labels": {
      "submit": "KIRIM",
      "consentDeclined": "Terima kasih atas waktu Anda."
    }
  },
  "missingValuePolicy": {
    "allowOptionalSkipWithoutReason": true,
    "categories": [
      {
        "code": "NOT_ASKED_BRANCH",
        "numericCode": -98,
        "description": "Tidak ditanyakan karena aturan percabangan"
      },
      {
        "code": "SKIPPED_UNKNOWN_REASON",
        "numericCode": -99,
        "description": "Pertanyaan opsional dibiarkan kosong oleh responden"
      },
      {
        "code": "TIDAK_INGIN_MENJAWAB",
        "numericCode": -96,
        "description": "Responden memilih tidak ingin menjawab"
      },
      {
        "code": "TIDAK_BERLAKU",
        "numericCode": -95,
        "description": "Responden memilih tidak berlaku"
      }
    ]
  },
  "respondentCategories": [
    {
      "categoryId": "WARGA_SENIOR",
      "label": "Warga Senior (>= 60 th)",
      "rule": "USIA >= 60",
      "countInUniqueTarget": true
    },
    {
      "categoryId": "WARGA_UMUM",
      "label": "Warga Dewasa (18-59 th)",
      "rule": "USIA >= 18 && USIA < 60",
      "countInUniqueTarget": false
    }
  ],
  "quotaMonitoring": {
    "enabled": true,
    "mode": "DYNAMIC_MAJORITY",
    "baselineTotal": 0,
    "baselineTarget": 0,
    "targetMin": 40,
    "targetMax": 60,
    "comparisonCapWarning": 20
  },
  "duplicateDetection": {
    "exactByFormResponseId": true,
    "softWindowMinutes": 3,
    "autoDeleteSoftDuplicates": false,
    "fingerprintFields": [
      "USIA",
      "KEPUASAN_ANTRIAN",
      "KEPUASAN_INFO",
      "KEPUASAN_RUANG"
    ]
  },
  "sections": [
    {
      "sectionId": "SEC_SETUJU",
      "title": "Persetujuan Partisipasi",
      "defaultNext": "SUBMIT",
      "questions": [
        {
          "fieldCode": "SETUJU",
          "type": "MULTIPLE_CHOICE",
          "role": "CONSENT",
          "title": "Apakah Anda bersedia mengikuti survei contoh layanan komunitas ini secara sukarela?",
          "required": true,
          "options": [
            "Ya, bersedia",
            "Tidak bersedia"
          ],
          "branches": {
            "Ya, bersedia": "SEC_GERBANG_USIA",
            "Tidak bersedia": "SUBMIT"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_GERBANG_USIA",
      "title": "Konfirmasi Usia",
      "defaultNext": "SUBMIT",
      "questions": [
        {
          "fieldCode": "GERBANG_USIA",
          "type": "MULTIPLE_CHOICE",
          "role": "SCREENING",
          "title": "Apakah usia Anda saat ini sudah 18 tahun atau lebih?",
          "required": true,
          "options": [
            "Ya, 18 tahun atau lebih",
            "Belum (di bawah 18 tahun)"
          ],
          "branches": {
            "Ya, 18 tahun atau lebih": "SEC_PENILAIAN",
            "Belum (di bawah 18 tahun)": "SUBMIT"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_PENILAIAN",
      "title": "Penilaian Layanan Komunitas",
      "description": "Skala 1 (Sangat Kurang) sampai 5 (Sangat Baik). Biarkan kosong bila tidak mengalami.",
      "defaultNext": "SEC_KENDALA",
      "questions": [
        {
          "fieldCode": "USIA",
          "type": "TEXT",
          "role": "SCREENING",
          "title": "Berapa usia Anda saat ini (dalam tahun penuh)?",
          "required": true,
          "validation": {
            "kind": "INTEGER_RANGE",
            "min": 18,
            "max": 120,
            "errorText": "Masukkan angka bulat 18 sampai 120."
          }
        },
        {
          "fieldCode": "KEPUASAN_ANTRIAN",
          "type": "SCALE",
          "role": "CORE_ITEM",
          "title": "Bagaimana kejelasan alur antrian pada layanan balai warga?",
          "required": false,
          "scaleBounds": {
            "min": 1,
            "max": 5,
            "minLabel": "Sangat Kurang",
            "maxLabel": "Sangat Baik"
          }
        },
        {
          "fieldCode": "KEPUASAN_INFO",
          "type": "SCALE",
          "role": "CORE_ITEM",
          "title": "Bagaimana kemudahan memperoleh informasi persyaratan layanan?",
          "required": false,
          "scaleBounds": {
            "min": 1,
            "max": 5,
            "minLabel": "Sangat Kurang",
            "maxLabel": "Sangat Baik"
          }
        },
        {
          "fieldCode": "KEPUASAN_RUANG",
          "type": "SCALE",
          "role": "CORE_ITEM",
          "title": "Bagaimana kenyamanan tempat duduk di ruang tunggu layanan?",
          "required": false,
          "scaleBounds": {
            "min": 1,
            "max": 5,
            "minLabel": "Sangat Kurang",
            "maxLabel": "Sangat Baik"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_KENDALA",
      "title": "Pengalaman Kendala",
      "defaultNext": "SEC_PENUTUP",
      "questions": [
        {
          "fieldCode": "ADA_KENDALA",
          "type": "MULTIPLE_CHOICE",
          "role": "EXPERIENCE",
          "title": "Apakah Anda mengalami kendala saat mengurus layanan pada kunjungan terakhir?",
          "required": false,
          "options": [
            "Ya",
            "Tidak",
            "Tidak ingat"
          ],
          "branches": {
            "Ya": "SEC_RINCIAN_KENDALA",
            "Tidak": "SEC_PENUTUP",
            "Tidak ingat": "SEC_PENUTUP"
          }
        }
      ]
    },
    {
      "sectionId": "SEC_RINCIAN_KENDALA",
      "title": "Rincian Kendala",
      "defaultNext": "SEC_PENUTUP",
      "questions": [
        {
          "fieldCode": "JENIS_KENDALA",
          "type": "CHECKBOX",
          "role": "EXPERIENCE",
          "title": "Kendala apa yang Anda alami?",
          "required": false,
          "options": [
            "Waktu tunggu lama",
            "Petunjuk kurang jelas",
            "Kursi tunggu terbatas",
            "Tidak ada kendala"
          ],
          "exclusiveOptions": [
            "Tidak ada kendala"
          ],
          "allowOther": true
        }
      ]
    },
    {
      "sectionId": "SEC_PENUTUP",
      "title": "Penutup & Kanal Distribusi",
      "defaultNext": "SUBMIT",
      "questions": [
        {
          "fieldCode": "MODA_ISI",
          "type": "MULTIPLE_CHOICE",
          "role": "METADATA",
          "title": "Bagaimana cara Anda mengisi survei ini?",
          "required": false,
          "options": [
            "Mengisi sendiri di HP",
            "Dibantu keluarga/pendamping"
          ]
        },
        {
          "fieldCode": "SUMBER_TAUTAN",
          "type": "MULTIPLE_CHOICE",
          "role": "METADATA",
          "title": "Dari mana Anda memperoleh tautan survei ini?",
          "required": false,
          "options": [
            "Pesan WhatsApp",
            "QR Code di papan pengumuman",
            "Lainnya"
          ]
        }
      ]
    }
  ]
}
  };
  return locale === 'id' ? schemas.id : schemas.en;
}

function getSyntheticLiveTestCases(locale) {
  var allCases = {
  "notice": "100% SYNTHETIC TEST DATA FOR SANDBOX LIVE PILOT ONLY. NOT REAL RESPONDENT DATA.",
  "version": "0.1.0",
  "en": {
    "surveyId": "CAMPUS_LIB_DEMO",
    "cases": [
      {
        "caseId": "LIVE-EN-01-COMPLETE",
        "expectedOutcome": "PILOT_EXCLUDED (would be VALID_COMPLETE in MAIN)",
        "answers": {
          "CONSENT": "Yes, I agree",
          "AGE_GATE": "Yes, 18 or older",
          "AGE_YRS": "23",
          "SAT_SPACE": "4",
          "SAT_CATALOG": "5",
          "SAT_WIFI": "4",
          "ROLE": "Undergraduate",
          "USED_ASSIST": "Yes",
          "ASSIST_TOPICS": [
            "Finding books",
            "Citation tools"
          ],
          "SUGGESTION": "Extend evening study hours during finals.",
          "CHANNEL": "Library desk QR code"
        }
      },
      {
        "caseId": "LIVE-EN-02-PARTIAL-SKIP",
        "expectedOutcome": "PILOT_EXCLUDED (optional SAT_CATALOG/SAT_WIFI skipped -> -99)",
        "answers": {
          "CONSENT": "Yes, I agree",
          "AGE_GATE": "Yes, 18 or older",
          "AGE_YRS": "29",
          "SAT_SPACE": "3",
          "ROLE": "Prefer not to say",
          "USED_ASSIST": "No"
        }
      },
      {
        "caseId": "LIVE-EN-03-DECLINE-CONSENT",
        "expectedOutcome": "Branches immediately to SUBMIT on SEC_CONSENT",
        "answers": {
          "CONSENT": "No, I do not agree"
        }
      },
      {
        "caseId": "LIVE-EN-04-UNDER-18",
        "expectedOutcome": "Branches immediately to SUBMIT on SEC_AGE_GATE",
        "answers": {
          "CONSENT": "Yes, I agree",
          "AGE_GATE": "No, under 18"
        }
      },
      {
        "caseId": "LIVE-EN-05-FORMULA-INJECTION-AND-CONFLICT",
        "expectedOutcome": "Formula neutralized in RAW/CLEAN; exclusive checkbox conflict flagged",
        "answers": {
          "CONSENT": "Yes, I agree",
          "AGE_GATE": "Yes, 18 or older",
          "AGE_YRS": "31",
          "USED_ASSIST": "Yes",
          "ASSIST_TOPICS": [
            "Finding books",
            "None of the above"
          ],
          "SUGGESTION": "=1+1"
        }
      }
    ]
  },
  "id": {
    "surveyId": "COMM_SVC_DEMO_ID",
    "cases": [
      {
        "caseId": "LIVE-ID-01-COMPLETE",
        "expectedOutcome": "PILOT_EXCLUDED (valid complete ID semicolon locale)",
        "answers": {
          "SETUJU": "Ya, bersedia",
          "GERBANG_USIA": "Ya, 18 tahun atau lebih",
          "USIA": "62",
          "KEPUASAN_ANTRIAN": "4",
          "KEPUASAN_INFO": "4",
          "KEPUASAN_RUANG": "5",
          "ADA_KENDALA": "Ya",
          "JENIS_KENDALA": [
            "Waktu tunggu lama"
          ],
          "MODA_ISI": "Mengisi sendiri di HP",
          "SUMBER_TAUTAN": "QR Code di papan pengumuman"
        }
      },
      {
        "caseId": "LIVE-ID-02-DECLINE-CONSENT",
        "expectedOutcome": "Branches immediately to SUBMIT on SEC_SETUJU",
        "answers": {
          "SETUJU": "Tidak bersedia"
        }
      }
    ]
  }
};
  return locale === 'id' ? allCases.id : allCases.en;
}
