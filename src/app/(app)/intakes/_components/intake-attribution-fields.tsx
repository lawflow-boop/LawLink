"use client";

export type AttributionColleague = {
  id: string;
  name: string;
  role?: string;
};

export function splitAttributionColleagues(
  people: AttributionColleague[],
) {
  return {
    advisorOptions: people.filter(
      (person) =>
        person.role === "CLIENT_ADVISOR" ||
        person.role === "CASE_CONSULTANT",
    ),
    consultantOptions: people.filter(
      (person) => person.role === "CASE_CONSULTANT",
    ),
  };
}

export function IntakeAttributionFields({
  people,
  intakeAdvisorId,
  caseConsultantId,
  onIntakeAdvisorChange,
  onCaseConsultantChange,
}: {
  people: AttributionColleague[];
  intakeAdvisorId: string;
  caseConsultantId: string;
  onIntakeAdvisorChange: (value: string) => void;
  onCaseConsultantChange: (value: string) => void;
}) {
  const { advisorOptions, consultantOptions } =
    splitAttributionColleagues(people);

  return (
    <div
      data-testid="intake-attribution-fields"
      className="fitem"
      style={{ flexBasis: "100%" }}
    >
      <div className="frow">
        <div className="fitem">
          <label className="flabel" htmlFor="intake-advisor">
            接案顾问
          </label>
          <select
            id="intake-advisor"
            aria-label="接案顾问"
            className="finput"
            value={intakeAdvisorId}
            onChange={(event) => onIntakeAdvisorChange(event.target.value)}
          >
            <option value="">不指定</option>
            {advisorOptions.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
        <div className="fitem">
          <label className="flabel" htmlFor="case-consultant">
            谈案助理
          </label>
          <select
            id="case-consultant"
            aria-label="谈案助理"
            className="finput"
            value={caseConsultantId}
            onChange={(event) => onCaseConsultantChange(event.target.value)}
          >
            <option value="">不指定</option>
            {consultantOptions.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="t-xs t-mute">用于统计接案和谈案业绩，可选择同一人。</div>
    </div>
  );
}
