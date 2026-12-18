import { Matches } from 'class-validator';

export class RequestUpdateDto {
  @Matches(/^candledesk-v\d+\.\d+\.\d+$/, { message: 'tag tem de ser candledesk-vX.Y.Z' })
  tag!: string;
}
